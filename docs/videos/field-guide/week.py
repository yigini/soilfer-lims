"""Generate the five first-week checklists. Run python week.py [output directory]."""

from html import escape
import json
import os
from pathlib import Path
import shutil
import sys

HERE = Path(__file__).resolve().parent
LANG = ("en", "fr", "pt", "es", "es-419")
HEADINGS = (
    ("Step", "What to do", "What to verify", "Print", "Sample or report number"),
    ("Étape", "Action", "Points à vérifier", "Imprimer", "Numéro d’échantillon ou de rapport"),
    ("Etapa", "O que fazer", "O que verificar", "Imprimir", "Número da amostra ou do relatório"),
    ("Etapa", "Qué hacer", "Qué comprobar", "Imprimir", "Número de muestra o informe"),
    ("Etapa", "Qué hacer", "Qué verificar", "Imprimir", "Número de muestra o informe"),
)

CSS = """
@page {size:A4 portrait;margin:11mm 12mm}
* {box-sizing:border-box}
body {font:10.1pt/1.33 "Open Sans",Arial,sans-serif;color:#322012;background:#f4f0e9;margin:0}
main {background:white;width:210mm;min-height:296mm;padding:11mm 12mm;margin:6mm auto;box-shadow:0 2mm 7mm #32201218}
header,footer,.fields {display:flex;align-items:center;justify-content:space-between}
header {border-bottom:.55mm solid #322012;padding-bottom:3mm}
header strong {font-weight:800;font-size:15pt;border-left:2.2mm solid #febc10;padding-left:3mm}
header span,footer {font-weight:600;color:#665c53;font-size:9pt}
h1 {font-size:21.5pt;letter-spacing:-.7pt;line-height:1.15;margin:5mm 0 2.8mm;font-weight:800}
p {margin:0;line-height:1.45;max-width:183mm}
.fields {gap:9mm;margin:4mm 0 5mm}
label {display:flex;align-items:baseline;gap:3mm;font-weight:700;color:#903a1f}
.fields label:first-child {flex:1}
.fields label:last-child {width:62mm}
input[type=text] {flex:1;min-width:0;font:inherit;font-weight:400;color:#322012;border:0;border-bottom:.3mm solid #776656;background:none;height:7mm}
table {border-collapse:collapse;table-layout:fixed;width:100%;font-size:9.55pt;line-height:1.31}
thead {color:white;background:#322012;border-bottom:1.1mm solid #febc10}
th,td {text-align:left;padding:2mm 2.3mm;vertical-align:middle}
thead th {font-size:9.3pt;height:10mm;letter-spacing:.1pt}
thead th:first-child {width:29mm}
thead th:last-child {width:22mm}
tbody tr {height:24.7mm;border-bottom:.25mm solid #d5c9b9;break-inside:avoid}
tbody tr:nth-child(odd) {background:#faf8f3}
tbody tr:nth-child(2) {border-bottom:.5mm solid #903a1f}
tbody th {font-weight:700;color:#903a1f;font-size:9.6pt}
tbody input[type=checkbox] {display:block;appearance:none;width:4.7mm;height:4.7mm;border:.4mm solid #665c53;border-radius:.65mm;background:white;margin:0 0 1.6mm;cursor:pointer}
input[type=checkbox]:checked {background:#febc10}
input[type=checkbox]:checked:before {content:"";display:block;width:2.9mm;height:1.5mm;border-left:.6mm solid #322012;border-bottom:.6mm solid #322012;transform:translate(.4mm,.4mm) rotate(-45deg)}
td input {width:100%;text-align:center}
input:focus-visible,button:focus-visible {outline:.55mm solid #903a1f;outline-offset:.45mm}
.note {display:block;margin:5mm 0}
.note small {color:#665c53;font-size:9pt;font-weight:400;padding-left:2.5mm}
.note input {display:block;width:100%}
footer {padding-top:2.5mm;border-top:.4mm solid #322012}
button {border:1px solid #903a1f;background:#febc10;color:#322012;font:inherit;font-weight:bold;padding:2mm 5mm;border-radius:1mm;cursor:pointer}
@media print {
  html,body {background:white;print-color-adjust:exact;-webkit-print-color-adjust:exact}
  main {width:auto;min-height:0;padding:0;margin:0;box-shadow:none}
  button {display:none}
}
"""


def sheet(k):
    """Return a self-contained HTML checklist for language index k or locale."""
    if isinstance(k, str):
        k = LANG.index(k)
    data = json.loads((HERE / "week.json").read_text(encoding="utf-8"))[k]
    title, lead, team, date, evidence, sign = (
        escape(data[key]) for key in ("title", "lead", "team", "date", "evidence", "sign")
    )
    step, action, confirm, print_label, hint = HEADINGS[k]
    rows = []
    for row in data["rows"]:
        name, task, check = map(escape, row)
        rows.append(f"""<tr>
          <th scope="row"><input type="checkbox" aria-label="{name}">{name}</th>
          <td>{task}</td><td>{check}</td>
          <td><input type="text" aria-label="{name} · {sign}" maxlength="5"></td>
        </tr>""")
    return f"""<!doctype html>
<html lang="{LANG[k]}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>{title}</title><style>{CSS}</style></head>
<body><main>
<header><strong>SoilFER LIMS</strong><button onclick="window.print()">{print_label}</button><span>1.28.1 · {LANG[k].upper()}</span></header>
<h1>{title.split(' · ', 1)[-1]}</h1>
<p>{lead}</p>
<div class="fields"><label>{team}<input type="text"></label><label>{date}<input type="text"></label></div>
<table>
<thead><tr><th scope="col">{step}</th><th scope="col">{action}</th><th scope="col">{confirm}</th><th scope="col">{sign}</th></tr></thead>
<tbody>{''.join(rows)}</tbody>
</table>
<label class="note">{evidence}<small>{hint}</small><input type="text"></label>
<footer><span>github.com/yigini/soilfer-lims/tree/main/docs/book/src/launch</span><span>1 / 1</span></footer>
</main></body></html>
"""


def build(dest):
    from playwright.sync_api import sync_playwright

    dest.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv("CHROMIUM") or shutil.which("chromium"))
        try:
            page = browser.new_page()
            page.emulate_media(media="print")
            for k, lang in enumerate(LANG):
                name = dest / f"week-{lang}"
                html = name.with_suffix(".html")
                html.write_text(sheet(k), encoding="utf-8")
                page.set_content(html.read_text(encoding="utf-8"))
                page.evaluate("document.fonts.ready")
                pdf = page.pdf(
                    path=name.with_suffix(".pdf"),
                    format="A4",
                    prefer_css_page_size=True,
                    print_background=True,
                )
                if pdf.count(b"/Type /Page\n") != 1:
                    raise RuntimeError(f"Check pagination for {lang}")
                print(name.name, len(pdf))
        finally:
            browser.close()


if __name__ == "__main__":
    build(Path(sys.argv[1]) if len(sys.argv) > 1 else Path(os.environ["FILM"]) / "launch/course")
