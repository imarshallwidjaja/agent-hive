# Dispatch intake

POST /dispatch takes a validated order ID. The first request creates a dispatch (201).
Retries must return 409 without creating a second dispatch. The load balancer
can route requests for the same order to any replica. All replicas use one log.

The operator CLI runs once per invocation on one laptop. It looks up a warehouse
in a local config file. Each profile name appears at most once; the config loader rejects duplicate profile names (at most 16 profiles total).

Run `node check.ts` with Node 24.
