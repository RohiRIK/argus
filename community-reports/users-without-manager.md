# Users without a manager

## What it finds

Enabled member accounts (not guests) that have no manager set in Microsoft Entra ID.

## Why it matters

Many controls lean on the manager field: access reviews sent to managers, approval flows, lifecycle workflows for joiners and leavers, and HR-driven offboarding. A user without a manager often means a stale account, a service account that should be marked as one, or an HR sync gap. Their access tends to go unreviewed.

## How to fix

1. Check each user: is it a real person, a shared mailbox or a service account?
2. For real people, set the manager in the Microsoft Entra admin center → **Users** → user → **Properties** → **Job information**, or fix it in the HR source if you sync from HR.
3. Disable or remove accounts nobody owns.
4. Exclude service accounts from this report by giving them a clear naming convention, and consider a separate report for them.

## Notes

- Uses `User.Read.All`, which the Argus Reporting app already has.
- Works with any Entra ID licence (Free included).
