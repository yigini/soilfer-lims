# Import Historical or Legacy Soil Data

> *Time:* 15 minutes.
> *Who can do this:* Sample Reception, Laboratory Managers and Super Administrators.

If your laboratory has past soil test results in spreadsheets, you can add them to SoilFER LIMS. They appear in **Data Results** and its downloads, marked as **Historical**. Each result needs a real parameter, method and unit.

---

## Before You Start

- Save the spreadsheet as CSV: one row per sample, one name per column in the first row. Commas, semicolons and tabs all work.
- One column must have the sample code. The other columns can be in any order. These are optional: latitude and longitude (decimal degrees), depth (two columns, or one like `0-20`), sampling date (`2015-03-12`, `12/03/2015` as day/month/year, or only the year) and site name.
- Find out which method and unit were used for each result.

---

## Steps

### Step 1: Choose the file

1. In the side menu, open **Import historical data**.
2. Choose the file, or paste its text. Choose the **Laboratory** if you have more than one.
3. Click **Read the file**.

### Step 2: Say what each column contains

1. Check the **Column with the sample code** and how the **decimals** are written.
2. Choose a **Project** if you want one. Projects that take their samples only from KoboToolbox do not accept a file.
3. For each column, choose the sample data or the analysis it contains. Leave **Do not import** for the others.
4. For each analysis, choose the **Method** and the **Unit in the file**. The LIMS fills them in only when there is a single possibility. If the unit is not the one the LIMS uses for the analysis, the value is converted and the original is kept with the sample.

### Step 3: Check and save

1. Click **Check the file**. Nothing is saved yet. You see how many samples are ready and why other rows are refused.
2. Click **Save**. The file is saved in parts. If the connection fails, click **Save** again: nothing is repeated.

---

## What If Something Goes Wrong?

| Problem | What to Do |
| :--- | :--- |
| *A row is not saved* | The list gives the reason: repeated code, code already in the LIMS, wrong coordinates, date or number. Download the list, correct the file and import it again; the samples already saved are refused, not repeated. |
| *A value is* **Outside the usual limits** | It will be saved. Check first that the unit and the decimals are right. |
| *A parameter or method is missing from the list* | Add or activate it first (see [Switch On Analytical Methods, Calculations, and QC Rules](./enable-methods-and-qc-rules.md)). |
| *You imported the wrong file* | An import cannot be undone from this page. Ask your administrator. |

---

## Related Tasks

- [Switch On Analytical Methods, Calculations, and QC Rules](./enable-methods-and-qc-rules.md)
- [Controlled Units & Agronomic Interpretation](../usage/agronomic-interpretation.md)
- [Data Exchange, NSIS / OpenNSIS & API v2](../usage/data-exchange.md)

---

### For the QA Person

- Historical results are never shown as measured or reviewed in the LIMS: the origin is **Historical** and nobody appears as approver. If the same analysis is later ordered for the sample, its own reviewed result is used instead.
- An import never changes a sample that already exists.
- Each sample keeps the file name, the row and the original value and unit.
