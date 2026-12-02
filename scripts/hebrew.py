"""Small Hebrew text utilities shared by the index builders and the search CLI.
The website's app.js applies the same matching rule in JavaScript.

Prefix handling is corpus-aware: a prefix (ו/ה/ב/ל/מ/ש/כ and clusters) is stripped only when the
remaining word also appears on its own in the corpus, so "משפחה" stays "משפחה" while
"והשופטת" becomes "שופטת"."""
import re
from collections import Counter

NIQQUD = re.compile(r"[֑-ׇ]")
TOKEN = re.compile(r"[א-תa-zA-Z0-9]+(?:[\"'״׳][א-ת]+)?")
PREFIXES = ["וכש", "וש", "וה", "וב", "ול", "ומ", "וכ", "שה", "שב", "של", "שמ", "מה", "בה", "לה", "כש", "כה",
            "ו", "ה", "ב", "ל", "מ", "ש", "כ"]

STOP = set("""
של על את עם אל אם כי לא גם או אך רק זה זו זאת אלה אלו הוא היא הם הן אני אנו אתה כל כמו בין לפי אשר
היה היתה היו יהיה תהיה להיות יש אין כך כן עוד לאחר אחר אחרי טרם בו בה בהם בהן לו לה להם מן מכל ידי
וכי שכן אף אותו אותה אותם עצמו עצמה ביום כאמור לעיל שלא כדי מאחר ולא וכן ואף שאין שהיה שהוא שהיא
ככל כפי מה מי כאשר בעת שבה שבו לגבי בדבר בעניין ממנו ממנה הרי אולם ברם ואילו עליו עליה
עליהם לכך מכך בכך כלל יותר פחות מאוד מבלי בלא לבין בפני לפני אצל תוך מתוך ביותר זאת ועוד
""".split())

# Words present in nearly every decision: useless as topic keywords (still searchable).
DOMAIN_STOP = set("""
התלונה תלונה תלונות המתלונן המתלוננת מתלונן מתלוננת הנציב נציב הציבור שופטים שופט השופט השופטת שופטת
בית המשפט משפט החלטה ההחלטה החלטת תמצית תקציר נמצאה מוצדקת בתגובתו בתגובתה תגובת תגובתו תגובתה ציין
ציינה טען טענה טענות נטען הדיון דיון התיק תיק בעל בעלי דין הדין עורך כב אורי שהם אליעזר ריבלין אשר קולה
לאור האמור ראוי מקום הנציבות נציבות לשכת ס נשיא העליון בדימוס נמצא ניתן מצא העיר הערה עניין דבר דברים
שעה בעניינו בעניינה לעניין זה לכך הליך ההליך שופטי מבלי נוכח אף לציין בנסיבות יצוין כמו כן
""".split())


def normalize(text):
    text = NIQQUD.sub("", text or "")
    text = text.replace("״", '"').replace("׳", "'").replace("־", " ").replace("–", " ")
    return text.lower()


def tokens(text):
    return [t.replace('"', "").replace("'", "") for t in TOKEN.findall(normalize(text))]


class Stemmer:
    """Strip a Hebrew prefix only when the remainder is itself a corpus word."""

    def __init__(self, texts, min_count=2):
        self.vocab = Counter(t for tx in texts for t in tokens(tx))
        self.min_count = min_count
        self.cache = {}

    def __call__(self, tok):
        if tok in self.cache:
            return self.cache[tok]
        out = tok
        if re.match(r"^[א-ת]", tok) and len(tok) > 3:
            for p in PREFIXES:
                rest = tok[len(p):]
                if tok.startswith(p) and len(rest) >= 3 and self.vocab.get(rest, 0) >= self.min_count:
                    out = rest
                    break
        self.cache[tok] = out
        return out

    def terms(self, text, drop=STOP):
        out = []
        for t in tokens(text):
            if t in drop or len(t) < 2:
                continue
            s = self(t)
            if s in drop:
                continue
            out.append(s)
        return out
