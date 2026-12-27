# Support tickets

Members press **Open a ticket** on a support panel, or type `/ticket`, and get a private channel that only they and the support team can see. Code: `artifacts/api-server/src/services/supportTickets.ts`.

No database tables and no required environment variables. Ticket state is kept in the channel topic and archive parent, so it survives restarts and deploys.

## Server setup

1. Create a **private** category with "ticket" in its name (for example `PRIVATE TICKETS`). It must be hidden from `@everyone`.
2. Give the support roles **View Channel** on that category. Whoever can see the category can see every ticket. Non-bot roles with View Channel there are pinged when a ticket opens.
3. Give the Scanny bot these permissions on the active category: **View Channel**, **Send Messages**, **Manage Channels**, **Manage Permissions**. For closing/archiving, either give it permission to create private categories, or have a server manager create `Scanny Closed Tickets` with the same private category overwrites and bot permissions (including explicit View Channel denial for `@everyone`). No broad server-wide permission grant is needed when a compatible private archive already exists.
4. Optional: create a channel named `ticket-log`. The bot posts one line there when a ticket is opened or closed. Ticket contents are never copied to it.
5. Run `/ticketpanel` in the channel where the button should live (needs Manage Server). A panel that already has a button with the custom id `ticket:create` keeps working and does not need to be reposted.

## Where it appears

- **The button** exists only where someone posts a panel. Adding the bot to a server does not put a button anywhere.
- **`/ticket`** is registered per server, only in servers that have a ticket category. The bot registers it when it starts and when `/ticketpanel` is run, so a server that sets tickets up later gets it as soon as its panel is posted.
- **`/ticketpanel`** is a global command, so it is listed in every server the bot is in, but only for members with Manage Server.

Optional overrides when the names do not match: `SUPPORT_TICKET_CATEGORY_ID`, `SUPPORT_TICKET_LOG_CHANNEL_ID`.

## Behaviour

- **Open:** the button and `/ticket` do the same thing. Either creates `ticket-<username>` inside the ticket category with the category's permissions, then adds the requester. One open ticket per person per server.
- **Privacy checks:** the bot refuses to open a ticket if the category is visible to `@everyone`, and deletes a new ticket channel instead of adding the requester if that channel did not come out private.
- **Close:** the requester or a member with View Channel in the active support category can press **Close ticket**. Scanny moves the **same channel** to `Scanny Closed Tickets`, renames it `closed-<username>`, records the closed topic, and makes the requester read-only (including thread posting/creation; Discord administrators inherently bypass channel overwrites). Staff access and all existing channel history/IDs/links are preserved. Closed tickets are out of the active ticket category, not deleted. The requester can open a new ticket after the close is confirmed.
- **Archive capacity:** Scanny uses only an ACL-compatible private archive, adding `Scanny Closed Tickets 2`, etc. at the Discord 50-channel category limit (at most ten numbered archive categories). It never changes an existing archive's permissions or moves/deletes other tickets. If the bot can't create more categories, a server manager can manually create the next compatible private archive. If privacy, permissions, capacity or readback cannot be confirmed, the Close button remains retryable; the bot reports the failure rather than announcing a successful close. A network failure after an applied edit is reconciled by one read of that channel, not a blind repeated edit.
- **Existing closed tickets:** no automatic bulk archive or deletion runs on startup/deploy. Older closed channels remain in their original category until explicitly reviewed/moved. Already-disabled historic Close buttons cannot be pressed; staff may individually move those existing closed channels after verifying recipient/staff overwrites, with permission sync disabled, or use a separately reviewed migration. Never delete them merely to clear the queue. New archives are never selected as active ticket categories.
- **No call tracking in tickets:** a wallet or token address pasted in a ticket channel is not scanned and does not count as a call.
