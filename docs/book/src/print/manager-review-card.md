<div class="print-card">

# Manager Card: Reviewing, Failed QC & Reports

> *Pin this A4 card at the Laboratory Manager and QA Officer desks.*

---

## 1. Reviewing a Submitted Batch in Manager Task List

1. *Open the review queue:* Click **Manager Task List** in the left menu to see batches and samples with status **Submitted** (**Awaiting Review**).
2. *Check the batch QC verdict first:* Check the **Blank**, **Duplicate pair** and **Control** against the limits in **Policies**.
3. *Check cross-parameter plausibility flags:* Review any warning flags (for example, texture sum of fractions, exchangeable bases vs. CEC, C:N ratio, or carbonate vs. water pH).
4. *Select the final report value (for multiple tries or replicates):*
   - Open **Final report value** (**Choose the value to report**).
   - Pick **Use this try on report**, **Report mean** (average of agreeing tries within the **Repeatability limit**), **Report class from selected fractions** (for texture), or **Not reportable** (with a written **Reason**).
   - Click **Save final report value**.
5. *Approve or return for repeat:*
   - Click **Approve** on valid results. If **Require a second reviewer** is enabled in **Policies**, a second reviewer must approve any batch you measured yourself.
   - If a measurement needs re-testing, return it to the technician with a clear reason note. It appears in their **My Work** queue as **Returned**.

---

## 2. What to Do When a Batch Fails QC

1. *Inspect the failure in* **QA Dashboard** *or* **Manager Task List**: Find the failed blank, duplicate, in-house control soil (LRM), certified reference material (CRM) or calibration check.
2. *Choose the right action:*
   - *Typing or dilution-factor mistake on the raw reading:* Use a reviewed transcription correction with a mandatory reason (when **Allow reviewed transcription correction of undispositioned failed QC** is enabled).
   - *Continuing calibration drift mid-run:* Select **Repeat samples since last good instrument check** to re-run only the affected samples after recalibrating.
   - *Blank contamination or reference soil out of range:* Reject the batch (**Fail batch**) and return the affected samples for a fresh measurement try. Log a problem record in **QA Dashboard** if root-cause investigation is needed.

---

## 3. Issuing & Amending Official PDF Reports

1. *Check the approval.* In Simple, when **Auditor's OK** is on, wait for a separate auditor to accept the approved sample. Follow up a refusal and ask again. When this step is off, the manager's approval is final and the certificate says it was not audited.
2. *Issue the report.* Open the sample's **Reports** tab, check readiness and select **Authorize & release report**. Open the released certificate to print or download it.
3. *Amend a released report:* Approved and reported results are locked. If a correction or client retest is ever needed after release, open a formal report amendment (co-signed by a second person when **Require a second person for amendments** is enabled). Issuing the new revision automatically retires public links to the replaced report version.

{{#include ../_includes/pilot-support.md}}

</div>
