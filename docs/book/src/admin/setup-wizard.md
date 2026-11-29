# Set Up Your Lab with the Setup Wizard

> *Time:* 30 to 45 minutes
> *Who can do this:* Laboratory Manager, Super Administrator or Master User

The setup wizard takes you from a fresh install to a lab that can take its first real sample. It asks one simple question per screen. Most answers are already filled in, so if they look right, just press **Next**. Everything saves as you go, and you can stop and come back later. You can change every answer afterwards.

---

## Open the Wizard

- On your dashboard, the card **Finish setting up your lab** shows until your lab is ready. Click **Continue setup**.
- Or go to **Is your lab ready?** (`/setup`) and click **Set up step by step**.
- Or open `/setup/wizard` directly.

---

## The Steps

| Step | What it asks | Needed before the first real sample? |
| --- | --- | --- |
| **Welcome** | Which language you want to use. | — |
| **Your lab** | Your lab's name as it should appear on certificates, city, time zone and a help email for staff. Your logo can be added later from **Branding**. | Yes: name, time zone and help email. The logo can wait. |
| **How careful** | How careful the system should be: **Relaxed** (warns but lets you carry on, good while learning), **Strict** (stops the batch when a check fails, like an ISO 17025 audit) or **Just keep track** (records checks, never stops work). | Yes |
| **Tests** | Group the tests you usually do together (for example "Basic fertility"), so reception can order them in one click. | Yes, at least one group |
| **Checks** | The batch checks that come with your choice: batch size, blanks, duplicates, check soils and certified soils. Click **Yes, that's how we work** or **Change it**. | Comes with your choice above |
| **Instruments** | Your balance, pH meter and so on, and when each one was last calibrated. | Only for tests that need an instrument |
| **Check soils** | The known values of your check soil (and certified soil, if your rules ask for one). Fill in the values you have and add the rest later. | Only if your rules make these checks stop the batch |
| **Team** | Each person and what they do: checks and signs results, receives samples, does the tests, or quality checks. Each person gets a link that works once; send it by email or message and they choose their own password. | Yes, someone who checks and signs. Until you add others, the manager can receive and test. |
| **Connections** | Whether you collect samples with KoboToolbox. If you do, connect your form from the project page (see [KoboToolbox Field Integration](../usage/kobotoolbox.md)). | No |
| **Try it** | Print one test label and scan it back, to check your printer and scanner. This does not create a sample. | No, but recommended |
| **Ready** | What is done, what is still to do before the first real sample, and what can wait. | — |

Use **Back** and **Next** at the bottom of each screen. If a step is not finished yet you can press **Skip for now** and come back to it. On the first screen, **I'll do this later** takes you back to the dashboard. **All steps** shows where you are.

---

## When the Wizard Ends

The **Ready** step runs the same check as the **Is your lab ready?** page:

- **To do before the first real sample:** something a real sample would get stuck on. Click **Go to this step** to fix it.
- **Can wait until later:** fine to finish after go-live, for example your logo. These stay on your dashboard until they are done.

**Open the lab** works once nothing is left in the first list.

---

## Related Tasks

- [Lab Go-Live Checklist](./go-live-checklist.md) for the full list of checks before pilot day one.
- [Your First Day as a Laboratory Administrator](../start/first-day-admin.md) if you prefer to set up each screen by hand.
- [Choose a Quality Preset and Customize Laboratory Policies](./configure-presets-and-policies.md) to change the rules later.
