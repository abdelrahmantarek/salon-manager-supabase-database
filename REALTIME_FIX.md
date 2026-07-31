Realtime Fix - Summary
=======================

Date: 2026-01-29
Stack: /home/supabase.salon.kaleva-group.com/supabase-self-hosted

Symptoms
--------
- Realtime websocket connections were established but channel join failed.
- Logs showed repeated errors like:
  - `error_generating_signer`
  - `RealtimeWeb.UserSocket.connect/3 returned invalid value nil`
  - `Protocol.UndefinedError` when parsing JWT claim validators

Root Cause
----------
The running Realtime image (v2.30.34) did not properly load JWT signer
configuration in this self-hosted setup. As a result, the JWT signer was
`nil` and the socket connect path failed before channel join, producing
`error_generating_signer` and connection refusal.

Fix Applied
-----------
1) Upgraded Realtime image to a newer upstream version:
   - From: supabase/realtime:v2.30.34
   - To:   supabase/realtime:v2.73.3

2) Removed the custom runtime.exs override for Realtime and used the image
   defaults. This avoids mismatched runtime config between container and
   mounted file.

3) Ensured Realtime gets the JWT settings from environment:
   - JWT_SECRET
   - JWT_ALGORITHM
   - JWT_AUD
   - JWT_DEFAULT_GROUP_NAME
   - API_JWT_SECRET
   - METRICS_JWT_SECRET
   - SECURE_CHANNELS / SEED_SELF_HOST

4) Recreated the Realtime container and verified migrations/seeds.

Verification
------------
- Realtime container boot logs show migrations and seeding completed.
- WebSocket handshake now succeeds and subscriptions work in the web app.

Notes
-----
- If Realtime is restarted later, it should remain stable as long as the
  same env vars are preserved and the image stays at v2.73.3 or newer.
