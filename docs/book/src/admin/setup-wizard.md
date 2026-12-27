# Set Up Your Lab with the Setup Wizard

> *Time:* 30 to 45 minutes
> *Who can do this:* Laboratory Manager, Super Administrator or Master User

The setup wizard takes you from a fresh install to a lab that can take its first real sample. It asks one simple question per screen. Most answers are already filled in, so if they look right, just press **Next**. Everything saves as you go, and you can stop and come back later. You can change every answer afterwards.

---

## Open the Wizard

- When a laboratory manager or a super administrator assigned to that lab signs in and a setup item still blocks the first real sample, the wizard opens automatically in full screen. To return to it from the dashboard, click **Continue setup** on the setup card.
- Or go to **Is your lab ready?** (`/setup`) and click **Set up step by step**.
- Or open `/setup/wizard` directly.

---

## The Steps

| Step | What it asks | Needed before the first real sample? |
| --- | --- | --- |
| **Welcome** | Which language you want to use. | — |
| **Version** | Choose **Simple** for a shared workbench and a small team or **Full** for the complete workflow. In Simple the manager passes tests to the shared workbench and an analyst takes them. | Check who can approve reports before inviting your team. |
| **Your lab** | Your lab's name as it should appear on certificates, city, time zone and a help email for staff. Your logo can be added later from **Branding**. | Yes: name, time zone and help email. The logo can wait. |
| **Quality control** | How careful the system should be: **Relaxed** (warns but lets you carry on, good while learning), **Strict** (stops the batch when a check fails, like an ISO 17025 audit) or **Just keep track** (records checks, never stops work). | Yes |
| **Analyses** | Tick the analyses your lab performs and select methods where needed. | Yes |
| **Packages** | Group the tests you usually do together (for example "Basic fertility"), so reception can order them in one click. | Yes, at least one group |
| **In every batch** | The batch checks that come with your choice: batch size, blanks, duplicates, check soils and certified soils. Click **Yes, that's how we work** or **We use different numbers**. Use **Return to Quality control** to change the preset. | Comes with your choice above |
| **Instruments** | Your balance, pH meter and so on, and when each one was last calibrated. | Only for tests that need an instrument |
| **Control samples** | The known values of your check soil (and certified soil, if your rules ask for one). Fill in the values you have and add the rest later. | Only if your rules make these checks stop the batch |
| **Team** | Each person and what they do: checks and signs results, receives samples, does the tests, or quality checks. Each person gets a link that works once; send it by email or message and they choose their own password. | A manager is required. In Simple, invite a separate **Auditor** when **Auditor's OK before a report** is on in **Policies**. |
| **Field samples** | Whether you collect samples with KoboToolbox. If you do, connect your form from the project page (see [KoboToolbox Field Integration](../usage/kobotoolbox.md)). | No |
| **Labels** | Print one test label and scan it back, to check your printer and scanner. This does not create a sample. | No, but recommended |
| **Ready** | What is done, what is still to do before the first real sample, and what can wait. | — |

Use **Back** and **Next** at the bottom of each screen. If a step is unfinished, **Skip for now** lets you come back to it. To return to the dashboard, use **I'll do this later** on the first screen or **Leave setup and go to the dashboard** on later screens. You can resume from the dashboard during the same sign-in session. **See all steps** shows where you are.

---

## When the Wizard Ends

The **Ready** step runs the same check as the **Is your lab ready?** page:

- **To do before the first real sample:** something a real sample would get stuck on. Click **Go to this step** to fix it.
- **Can wait until later:** fine to finish after go-live, for example your logo. These stay on your dashboard until they are done.

**Open the lab** works once nothing is left in the first list. In Simple, **Auditor's OK** is on by default. After manager approval, the auditor must agree before release. If the lab has disabled that step, the manager's approval is final and the certificate says it was not audited. The **Relaxed** quality preset leaves the auditor requirement unchanged.

**Try a practice sample** lets you rehearse without saving a sample or using a code. In Strict, a failed duplicate stops the exercise until a new practice pair passes. The example certificate uses the first reading for illustration. For real samples, follow the lab's review rules.

---

## Related Tasks

- [Lab Go-Live Checklist](./go-live-checklist.md) for the full list of checks before pilot day one.
- [Your First Day as a Laboratory Administrator](../start/first-day-admin.md) if you prefer to set up each screen by hand.
- [Choose a Quality Preset and Customize Laboratory Policies](./configure-presets-and-policies.md) to change the rules later.
