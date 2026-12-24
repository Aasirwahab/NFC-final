# Private setup

With ONBOARDING_ENABLED, new reps can read a company site, edit a card directly or paste a block from their own AI. The question links contain only a generic prompt. Edits, including empty fields, override drafts. The current screen, answer and unsaved edits use a per-rep browser draft until approval or Skip. Check the draft on the same phone. Website reads use the existing guarded reader and budget. Late website results remain private in Portfolio. Looks right sends the displayed changes to one transaction. A new avatar is uploaded on approval and removed on a failed database write. Storage and Postgres do not share a transaction.

Settings and Portfolio offer **Fill with my AI**. With SETUP_AGENT_ENABLED, choose **Copy private agent link**, add it as a remote MCP connector in an AI that supports custom servers, then say “set me up”. Anyone holding the URL can read setup fields and submit drafts until cancelled, replaced, approved or expired. Do not put links into chat, tickets or logs.

The stateless endpoint accepts JSON POST requests up to 32 KiB. It supports MCP 2025-03-26, 2025-06-18 and 2025-11-25, with no event stream. Limits are 120 requests per IP and 30 per token per minute and 20 changed writes per link. The only agent RPC looks up a SHA-256 digest, checks the 30-minute deadline under a row lock, and returns only setup values. No Supabase user token is issued. The agent has no approval tool. Agent data lives on the service-only rep_setup row and cascades on account deletion. Cancellation stops access and keeps drafts for review. Approval and Skip clear them.

Directory listings and daily assistant permissions are outside this release.
