# Guests invited in the last 7 days

## What it finds

Guest (B2B) accounts created in your tenant in the last 7 days, with who they are, when they were invited and whether they accepted.

## Why it matters

Every guest is an outside identity that can reach Teams, SharePoint and apps you share. Guests are often invited ad hoc by any user. A weekly look catches invitations nobody expected, typos in an email address, and guests invited to the wrong team before they gain access to data.

## How to fix

1. Open each guest in the Microsoft Entra admin center → **Users** and check who invited them (**Audit logs**, activity *Invite external user*).
2. If the guest is not expected, delete the account or block sign-in.
3. To limit who can invite guests, go to **External Identities** → **External collaboration settings** and set *Guest invite settings* to admins or specific roles only.
4. Use access reviews for guests so access ends when the work ends.

## Notes

- Uses `User.Read.All`, which the Argus Reporting app already has.
- Works with any Entra ID licence (Free included).
