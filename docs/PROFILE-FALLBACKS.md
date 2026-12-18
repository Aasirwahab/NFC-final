# LinkedIn profile photos

The rep-only profile worker uses a saved canonical LinkedIn member URL. It never runs from a prospect opening their page. No actor needs a LinkedIn login. A picture is optional.

## Staging and rollout

1. Keep the existing OpenRouter settings. Use server-only APIFY_TOKEN and PERSON_ENRICH_ENABLED=true on the deployment. Leave APIFY_PROFILE_ACTOR unset for the default harvestapi/linkedin-profile-scraper.
2. Set APIFY_PROFILE_FALLBACKS=true only after approving both additional actors. A fresh eligible lookup can send the same public URL to datadoping/linkedin-profile-scraper and then apimaestro/linkedin-profile-detail. Email lookup is explicitly disabled. Each actor start spends a separate daily lookup. No token or URL belongs in a log.
3. Deploy to staging first. Use an authorised test profile on a new lead and verify the owner sees the right photo in People and About them, then remove it. Verify another rep and the signed-out recipient cannot access it. Check actor usage and account limits before rollout.
4. Disable the fallback flag and redeploy to return to the original single actor. Disable person enrichment and redeploy to stop profile lookups entirely.

A missing result, missing photo on an exact match, network error or server error can advance to the next actor. A backup must return the same profile URL or public identifier. A named lead needs an exact name match for a backup. A backup photo never overwrites the primary text. Account refusal, throttling in fallback mode, a timeout, removal or a changed link stop the chain. Cached results are reused. This change does not automatically look up historical leads or refresh expired photo links. The service may return no public photo.
