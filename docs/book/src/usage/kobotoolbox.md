# KoboToolbox Field Integration

> *Time:* 10 minutes
> *Who can do this:* Laboratory Managers of the project's lab (or its servicing lab) and administrators link, change and sync connections. Reception staff receive the bags.

[KoboToolbox](https://www.kobotoolbox.org/) is a free mobile survey tool widely used by field soil sampling teams. SoilFER LIMS connects to your project's KoboToolbox survey so field collection forms flow straight into your laboratory's **Expected Arrivals** queue without manual re-typing.

---

## 1. Connect a Project to KoboToolbox

Each KoboToolbox link belongs to a project and points to the laboratory that will receive the soil bags (the **Destination lab**).

You need three things from KoboToolbox:

- the **Kobo server URL** (usually `https://kf.kobotoolbox.org`, or your own server such as `https://kf.soilfer-data.fao.org`),
- the **Form / asset ID** of your survey,
- an **API Token** from the *same* server as the form. A token from a different server will not work.

### Option A: When you create the project

1. Click **Projects** in the left menu and click **Create Project**.
2. Choose a Kobo project type (**SoilFER Country Project** or **KoboToolbox Linked**).
3. Under **KoboToolbox Data Connection**, fill in **Form / Asset ID**, **API Token** and **Kobo server URL**.
4. Save the project.

### Option B: Link a form to a project that already exists

1. Click **Projects** in the left menu and open your project.
2. Select the **Data connections** tab. The **Kobo field collection** card shows **Not linked**.
3. Open **Link a Kobo form** and enter the **Kobo server URL**, **Form / asset ID** and **API Token**.
4. Click **Link and test**. The LIMS saves the link and checks it with KoboToolbox straight away.
   - If KoboToolbox accepts the details, the card shows **Configured**.
   - If not, you see *"Saved, but Kobo did not accept these details, so the connection stays disabled."* Check that the token comes from the same server as the form, then fix it under **Connection settings** (below).

### Change the server, form or token later

1. On the **Data connections** tab, open **Connection settings** on the **Kobo field collection** card.
2. Change the **Kobo server URL** or **Form / asset ID**. To change the token, type the new one in **New API token**. Leave that box empty to keep the current token (the saved token is never shown).
3. Click **Save and test**. When it works you see *"Saved and connected to form …"* with your form's name.

> [!NOTE]
> When you change the form, the next sync reads the new form from the beginning.

### Map your survey's fields

Open **Soil profile field mapping** on the same card if your survey uses its own field names for the soil pit, site or depths. Enter the exact Kobo paths (for example `soil/pit_id`) and click **Save**. Changes apply to new submissions only.

### Pause a connection

Click **Disable** to stop syncing for a while, and **Enable** to start again. The badge shows **Configured** when the connection is on and **Disabled** when it is off.

---

## 2. Bring Field Submissions into Expected Arrivals

The LIMS checks each active connection automatically (every 15 minutes unless your administrator set another interval). You can also sync by hand:

- **One project:** on the project's **Data connections** tab, click **Sync Now**.
- **All projects at once:** on the **Samples** page, click **Sync All Projects**.

New field submissions appear in **Sample Reception** under **Expected Arrivals** with status **Expected** (**Not received yet**).

### Reading the Sync Now message

After **Sync Now**, the card tells you what happened:

- *"Sync complete: 12 new samples imported from 6 new Kobo submissions."* Everything worked. One submission can hold several bags, so the numbers can differ.
- *"Kobo returned no new submissions for this form."* There is nothing new in KoboToolbox since the last sync. Check that the field team has sent their forms and that the right form is linked.
- *"… submissions have no site ID or barcode the LIMS recognises (expected fields such as site_id, barcode_d1, barcode_d2)."* The form uses different field names. The message lists the fields it found. Fix the form or the field mapping. These submissions are **not** lost: they are read again on the next sync.
- *"… samples were skipped (reason)."* Some bags could not be added, for example because the barcode already exists. The reason is shown in brackets.
- An error message (in red) means the sync did not run, for example because the token was refused. It says why.

### Field facts are kept as they are

- *Collection dates:* Only the actual field collection date is stored. If the field team left it blank, the system never uses the tablet upload time instead.
- *Depths and GPS coordinates:* Zero depth (0 cm) and decimal depths (such as 0 to 20.5 cm) are kept without rounding. Missing coordinates stay blank rather than becoming zero.
- *Multi-depth soil pits:* When two bags come from different depth layers of the same soil pit, each bag gets its own laboratory sample code while sharing the same soil profile reference.

---

## 3. What Happens If Field Data Is Edited Later?

Sometimes a field coordinator corrects a typo in KoboToolbox *after* the form has already synchronized to the laboratory:

- *If nothing changed:* Re-syncing leaves all reception records, laboratory sample codes, and bench results untouched.
- *If source field data changed:* SoilFER LIMS saves the updated field revision, keeps the original laboratory record safe, and places the sample **On Hold** so nothing is overwritten silently. A **Laboratory Manager** opens the sample, compares the field update against the physical bag, and resolves the hold with a written reason.

---

## 4. Physical Receipt at the Reception Desk

> [!IMPORTANT]
> *A KoboToolbox submission only means a sample was collected in the field—it does not mean the bag has arrived at the laboratory.*

- Every Kobo-synced sample stays in **Expected** (**Awaiting arrival**) until reception staff physically inspect the bag in **Sample Reception**.
- Samples that have not physically arrived cannot print permanent laboratory barcode labels. They also cannot complete drying or preparation checklists or enter **Workbench** runs.
- For the step-by-step reception checklist when the box arrives at your counter, see [Receive One Sample (Project or Walk-In)](../reception/receive-one-sample.md) and [Receive a Whole Box or Consignment](../reception/receive-consignment-box.md).

---

## External Resources

- *KoboToolbox Sign-Up:* [kobotoolbox.org](https://www.kobotoolbox.org/)
- *KoboToolbox Help Center:* [support.kobotoolbox.org](https://support.kobotoolbox.org/)
- *Creating Forms Guide:* [Creating Forms in KoboToolbox](https://support.kobotoolbox.org/creating_forms.html)

---

### For the QA Person

- *Server-side credential protection:* As noted on the **Kobo field collection** card (**API authentication credentials and secrets are protected by server-side access controls and strictly redacted from client responses.**), API tokens are never exposed in browser network responses after saving.
- *Fault-isolated sync:* If a submission has no site ID or barcode the LIMS recognises, SoilFER LIMS reports it in the **Sync Now** message and carries on with the healthy submissions. It holds the sync bookmark before that submission, so it is read again once the form or mapping is fixed.
