"""Surface profiles: how a ground material reacts under a foot.

A profile is a plain dict so it can be stored in material custom properties,
in JSON and in tests without any Blender type.

Fields
  sink       metres a foot sinks under full body weight (mud 6 cm, rock 0)
  friction   0..1 grip. Low friction lets a planted foot slide downhill
  roughness  degrees of deterministic micro-tilt per footprint (gravel, roots)
  settle     seconds the sink takes to settle; also the suction delay on lift
  slide_max  metres a planted foot may slide before it grips
  sound      footstep tag written to the event file (Godot audio bank key)
"""

FIELDS = ("sink", "friction", "roughness", "settle", "slide_max")

PRESETS = {
    "rock":   {"sink": 0.000, "friction": 0.90, "roughness": 2.5, "settle": 0.03, "slide_max": 0.000, "sound": "rock"},
    "gravel": {"sink": 0.012, "friction": 0.70, "roughness": 4.0, "settle": 0.08, "slide_max": 0.015, "sound": "gravel"},
    "dirt":   {"sink": 0.008, "friction": 0.75, "roughness": 1.5, "settle": 0.08, "slide_max": 0.008, "sound": "dirt"},
    "grass":  {"sink": 0.010, "friction": 0.65, "roughness": 1.2, "settle": 0.10, "slide_max": 0.010, "sound": "grass"},
    "moss":   {"sink": 0.018, "friction": 0.45, "roughness": 0.8, "settle": 0.14, "slide_max": 0.020, "sound": "moss"},
    "leaves": {"sink": 0.020, "friction": 0.55, "roughness": 2.0, "settle": 0.10, "slide_max": 0.015, "sound": "leaves"},
    "sand":   {"sink": 0.030, "friction": 0.55, "roughness": 0.8, "settle": 0.12, "slide_max": 0.020, "sound": "sand"},
    "mud":    {"sink": 0.060, "friction": 0.35, "roughness": 0.5, "settle": 0.25, "slide_max": 0.040, "sound": "mud"},
    "snow":   {"sink": 0.100, "friction": 0.45, "roughness": 0.6, "settle": 0.18, "slide_max": 0.025, "sound": "snow"},
    "ice":    {"sink": 0.000, "friction": 0.06, "roughness": 0.2, "settle": 0.02, "slide_max": 0.080, "sound": "ice"},
    "wood":   {"sink": 0.000, "friction": 0.80, "roughness": 0.3, "settle": 0.03, "slide_max": 0.000, "sound": "wood"},
    "water":  {"sink": 0.040, "friction": 0.40, "roughness": 0.3, "settle": 0.20, "slide_max": 0.030, "sound": "water"},
}

DEFAULT = "dirt"

# Material-name keywords (English and French) used when a material carries no
# explicit profile. Order matters: the first match wins.
KEYWORDS = (
    ("ice", ("ice", "glace", "frozen", "gel")),
    ("snow", ("snow", "neige")),
    ("mud", ("mud", "boue", "swamp", "marais", "clay", "argile")),
    ("water", ("water", "eau", "puddle", "flaque")),
    ("sand", ("sand", "sable", "beach", "plage")),
    ("gravel", ("gravel", "gravier", "pebble", "caillou")),
    ("rock", ("rock", "roche", "stone", "pierre", "cliff", "falaise", "concrete", "beton", "asphalt")),
    ("moss", ("moss", "mousse")),
    ("leaves", ("leaf", "leaves", "feuille", "litter")),
    ("grass", ("grass", "herbe", "lawn", "pelouse", "meadow", "prairie")),
    ("wood", ("wood", "bois", "plank", "planche", "floor", "parquet")),
    ("dirt", ("dirt", "terre", "soil", "sol", "ground", "path", "chemin")),
)


def preset(name):
    return dict(PRESETS.get(name, PRESETS[DEFAULT]))


def guess_from_name(name):
    low = (name or "").lower()
    for key, words in KEYWORDS:
        if any(w in low for w in words):
            return key
    return DEFAULT


def lerp(a, b, t):
    """Blend two profiles. The sound tag switches at the midpoint."""
    t = min(max(t, 0.0), 1.0)
    out = {f: a[f] + (b[f] - a[f]) * t for f in FIELDS}
    out["sound"] = b["sound"] if t >= 0.5 else a["sound"]
    return out


def apply_wetness(p, wetness):
    """Wet ground sinks more and grips less."""
    w = min(max(wetness, 0.0), 1.0)
    out = dict(p)
    out["sink"] = p["sink"] * (1.0 + 0.8 * w) + 0.004 * w
    out["friction"] = p["friction"] * (1.0 - 0.55 * w)
    out["settle"] = p["settle"] * (1.0 + 0.6 * w)
    out["slide_max"] = p["slide_max"] + 0.03 * w
    return out


def from_material(mat):
    """Resolve the base profile of a material.

    Custom properties win (tar_preset, then any tar_<field>), otherwise the
    material name is matched against KEYWORDS.
    """
    if mat is None:
        return preset(DEFAULT)
    base = preset(mat.get("tar_preset") or guess_from_name(mat.name))
    for f in FIELDS:
        key = "tar_" + f
        if key in mat:
            base[f] = float(mat[key])
    if "tar_sound" in mat:
        base["sound"] = str(mat["tar_sound"])
    return base
