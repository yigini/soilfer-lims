# Receive a Whole Box or Consignment

## What This Is For

Check in a shipping box, crate, or cooler containing many pre-registered soil bags from the same project in one session. You enter shared delivery and condition details once instead of typing them for each bag.

> *Screenshot placeholder — docs/book/src/img/screenshots/reception-consignment-batch.png (screenshot coming once the training data is ready): The **Sample delivery box** screen showing **Scan or Enter Sample ID to add...**, **Shared batch observations**, and the batch sample table.*

---

## Before You Start

- Sign in with a **Sample Reception** or **Laboratory Manager** account on the **Sign in to SoilFER LIMS** screen.
- Open the shipping box and count the physical soil bags inside.
- Locate the paper sample handover sheet if one was packed with the box.
- Click **Sample Reception** in the left menu.

---

## Steps

1. On the **Sample Reception & Intake** screen, click **Sample delivery box**.
   *You should see the batch check-in workspace with a scan bar at the top.*
2. Click **Scan or Enter Sample ID to add...** and scan (or type) the barcode on each soil bag.
   *You should see each matched **Expected** sample appear as a row in the batch table.*
3. Compare the number of bags in your box against the manifest count shown on screen (**Declared count**).
4. In **Shared batch observations**, enter the courier name in **Delivered By**.
5. Type any notes that apply to the whole box in **Intake Notes / Visual Observations**.
6. If all bags share the same weight and moisture, enter **Mass to apply (g)** and **Moisture to apply**. Then click **Apply entered mass and moisture to all rows**.
   *You can still edit the weight or condition on any individual row that differs from the rest.*
7. Enter the **sampling date** and **land use** for the box in **Shared batch observations**. Every bag starts with these values. If some bags were sampled on another day or in another field, change **Sampling date** or **Land use** on those rows in the batch table. A row that still follows the box shows **box** next to its date, and **use box value** puts a changed row back on the box value.
   *If your manifest file has a sampling date or land use column, those values are filled in for each bag when you import it. Dates can be written as YYYY-MM-DD or DD/MM/YYYY.*
8. If one bag is underweight but still acceptable, review its **Mass deficit** warning. Then tick **Acknowledge this sample’s mass warning** (confirm that you saw the low-weight warning) on that row.
9. If one bag arrived torn or leaking, remove it from the batch and record a problem record. See [Sample Arrived Damaged, Leaking, or Too Small](damaged-or-small-sample.md).
10. Click **Complete Intake** (or **Accept & Print Label**) to accept the box of samples.
   *You should see every accepted sample receive its **Permanent Lab ID**, move to **Accepted**, and open **Print labels**.*

---

## What Happens Next

All accepted samples in the box move to **Accepted** (**Waiting for drying**) and appear in the preparation queue. Print the barcode labels for the box and place the labelled bags on your drying trays.

---

## Receiving a Box of KoboToolbox Samples

A box of samples collected with KoboToolbox can be received in one go, as long as **every Sample ID appears only once in Kobo**. If Kobo has two records with the same Sample ID, the LIMS can't tell which record is the bag on your desk. It puts that sample on hold when the project is synchronized, and the whole box can't be completed until the hold is cleared.

Follow these steps in this order:

1. **Find and correct ID mistakes in KoboToolbox.** Ask the field coordinator to check the form's data for repeated Sample IDs (for example two sites typed with the same barcode) and correct them in Kobo.
2. **Bring the samples into the project.** Ask your **Laboratory Manager** to synchronize the project's Kobo form (see [KoboToolbox Field Integration](../usage/kobotoolbox.md)). Each sample then shows as **Awaiting arrival** in the project's **Samples & arrivals** tab.
3. **Receive the box.** In a project reception session, click **Receive a box** at the top (or use **Sample delivery box**). The box opens already set to that project. Click **Add samples awaiting arrival** to tick the samples in the box, or paste their IDs from the courier sheet and click **Tick these**. Then continue with the steps above.

Samples on hold are marked **On hold** as soon as you add them. Click **Take them out of the box** to receive the rest now.

**Depth in cm.** Kobo often records only the layer (**D1**, **D2**). A Laboratory Manager can set the depth for each layer once in the project's settings (**Sampling depth for Kobo layers (cm)**, for example D1 0–20 and D2 20–50). Reception then fills it in for each sample, and staff can still change it. A depth that Kobo already recorded always takes priority.

If you click **Complete Intake** and see **Kobo has more than one record for these sample IDs, so they are on hold**, the message lists the IDs. You can either fix them in Kobo and sync again (steps 1 and 2), or take those bags out of the box, remove their rows, and receive the rest now.

---

## If Something Goes Wrong

- *If one bag in the box is not registered in the project manifest →* Set that bag aside and complete intake for the matched bags first. Then follow [Unknown or Duplicate Sample ID & Missing Location](unknown-or-duplicate-id.md) for the unmatched bag.
- *If the* **Complete Intake** *button stays disabled →* Check whether any row has an unacknowledged **Mass deficit** warning or a missing required field.
- *If* **Complete Intake** *says some sample IDs are on hold →* See [Receiving a Box of KoboToolbox Samples](#receiving-a-box-of-kobotoolbox-samples) above.
- *If* **Complete Intake** *lists bags with no sampling date or land use →* Your lab requires these details. Fill them in for the whole box, or on the rows that are named.
- *If the box contains more or fewer bags than the paper manifest lists →* Record the bags physically present on your desk. Note the missing or extra bag codes in **Intake Notes / Visual Observations** so the project coordinator can follow up.

---

## For the QA Person

- Batch intake validates every sample row individually against your laboratory's **Policies** and method mass rules before committing the batch.
- Shared batch notes and individual row adjustments are stored on each sample's permanent intake record with the receiving officer's username and timestamp.
