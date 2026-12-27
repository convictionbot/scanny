# Public footer documents

The dashboard serves `public/{docs,privacy,eula,rules}.html` as ordinary guest-readable pages. The source directory is `artifacts/scanner-dashboard/public/`; `src/DocumentLinks.tsx` exposes the same URLs on the landing page, sign-in page and dashboard. Keep `/rules.html` and its existing section anchors stable for shared links. The print stylesheet selects the short Rules Sheet; the full rules remain available on screen.

## Before publishing a policy revision

- Have the operator confirm the responsible legal name and jurisdiction, a monitored private contact route (including for people without Discord), actual retention/deletion practices, hosting locations, and how support requests are verified and fulfilled. Add jurisdiction-specific details if applicable. No email address, retention deadline, arbitration clause or choice of law has been assumed.
- Review the Privacy Policy against the deployed integrations and data flows. The dashboard and account-linking sections describe the roles/positions release, not the older live version. Publish them together, or revise those passages for a standalone release.
- Review the hosted-service EULA with counsel before adoption. Footer links provide notice; they do not record affirmative acceptance. The EULA must not override the repository’s MIT license.
- Keep scoring and reward policy in `rules.html`, not in a second policy document. Update the short sheet and detailed sections together. Update the document date when policy changes.
