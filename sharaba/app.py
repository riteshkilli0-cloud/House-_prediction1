import os

from flask import Flask, request, jsonify, render_template
import pandas as pd
import joblib

BASE_DIR = os.path.dirname(os.path.abspath(__file__))

app = Flask(__name__)

# --- Existing model (unchanged, not retrained) ------------------------------
model = joblib.load(os.path.join(BASE_DIR, "knn_house_price.pkl"))


# --- Helpers for the frontend (read-only; they never touch the model) -------
def _clean(label):
    """'Super built-up  Area' -> 'Super built-up Area' (display only)."""
    return " ".join(str(label).split())


def _to_sqft(value):
    """Dataset total_sqft can be '1133 - 1384' or '34.46Sq. Meter'; keep clean numbers."""
    try:
        return float(value)
    except (TypeError, ValueError):
        parts = str(value).split("-")
        if len(parts) == 2:
            try:
                return (float(parts[0]) + float(parts[1])) / 2
            except ValueError:
                return None
    return None


def build_options():
    """Dropdown options come straight from the trained encoder so the strings
    sent to /predict are exactly the categories the model knows."""
    pre = model.named_steps["preprocessing"]
    enc = pre.named_transformers_["cat"]

    area_types = [a for a in enc.categories_[0] if isinstance(a, str)]

    # Locations below the encoder's min_frequency are lumped into one
    # "infrequent" bucket by the model, so only the frequent ones are listed.
    infrequent = set()
    if getattr(enc, "infrequent_categories_", None) is not None:
        inf = enc.infrequent_categories_[1]
        if inf is not None:
            infrequent = set(inf)
    locations = [
        l for l in enc.categories_[1] if isinstance(l, str) and l not in infrequent
    ]

    # Optional market context from the original CSV (skipped if file missing).
    stats = {}
    n_rows = None
    csv_path = os.path.join(BASE_DIR, "Bengaluru_House_Data.csv")
    if os.path.exists(csv_path):
        try:
            df = pd.read_csv(csv_path)
            n_rows = int(len(df))
            df["sqft"] = df["total_sqft"].map(_to_sqft)
            df = df[df["sqft"] > 100].dropna(subset=["location", "price"])
            df["pps"] = df["price"] * 100000 / df["sqft"]
            g = df.groupby("location").agg(count=("pps", "size"), median_pps=("pps", "median"))
            stats = g.to_dict("index")
        except Exception:
            stats = {}

    loc_items = []
    for l in locations:
        s = stats.get(l, {})
        loc_items.append({
            "value": l,
            "label": _clean(l),
            "count": int(s["count"]) if s else None,
            "median_pps": round(float(s["median_pps"])) if s else None,
        })
    loc_items.sort(key=lambda x: x["label"].lower())

    knn = model.named_steps.get("knn")
    return {
        "area_types": [{"value": a, "label": _clean(a)} for a in area_types],
        "locations": loc_items,
        "fallback_location": "Other",
        "meta": {
            "listings": n_rows,
            "k": getattr(knn, "n_neighbors", None),
        },
    }


OPTIONS = build_options()


# --- Routes -----------------------------------------------------------------
@app.route("/")
def home():
    return render_template("index.html")


@app.route("/health")
def health():
    return "House Price Prediction API is running!"


@app.route("/api/options")
def options():
    return jsonify(OPTIONS)


@app.route("/predict", methods=["POST"])
def predict():

    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return jsonify({"error": "Send a JSON body."}), 400

    try:
        house = pd.DataFrame([{
            'area_type': data['area_type'],
            'location': data['location'],
            'total_sqft': float(data['total_sqft']),
            'bath': int(data['bath']),
            'balcony': int(data['balcony']),
            'bhk': int(data['bhk'])
        }])
    except KeyError as e:
        return jsonify({"error": f"Missing field: {e.args[0]}"}), 400
    except (TypeError, ValueError):
        return jsonify({"error": "Invalid number in one of the fields."}), 400

    prediction = model.predict(house)

    return jsonify({
        "predicted_price": round(float(prediction[0]), 2)
    })


if __name__ == "__main__":
    app.run(debug=True, port=5000)
