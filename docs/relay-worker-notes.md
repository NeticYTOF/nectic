# Relay worker: open issues, 2026-12-12

Written after the live path went back to ntfy. Nothing here is deployed; the worker
version left running is 31393f49 and the repo is the source of truth.

## Symptom

`POST /publish` returns 200. The item is then neither delivered to the waiter that
was already open nor visible to a later `GET /wait` on the same topic. It happened
three times in one evening and cost real answers.

## What it is not

- Not topic matching. That was a real bug (deliver popped before checking for a
  matching waiter, so a bot-topic waiter caused every requests item to be popped and
  dropped) and it is fixed in 41ccfd46 with a regression test. The loss persisted
  after that fix was deployed and proven with a clean publish/wait pair.
- Not head-of-line blocking. `pop` was rewritten to skip still-leased items and put
  them at the tail, so an abandoned item cannot hold the queue behind it.

## The strongest clue

`GET /debug` returns `items` and `queues`. At one point it showed `items: 76` while
the requests queue held 5 ids and the bot queue held a handful. So roughly sixty
items existed in `state.items` and were in no queue at all. An item that is popped
is removed from its queue; it only returns when `sweepLeases()` sees an expired lease
and re-enqueues it. So the queue can silently drain into "leased forever" whenever a
sweep does not run.

`sweepLeases()` runs in two places: at the top of `pop()`, and in the Durable Object
`alarm()`. If the alarm is not actually being delivered, the only thing that requeues
anything is a later wait. That fits every observation: a wait right after a publish
works when the same live instance still holds the item, and anything that survives an
instance restart or an abandoned lease is invisible until some unrelated wait sweeps.

## First things to check next time

1. Are `publish` and `wait` landing on the same Durable Object instance? Log the
   instance id (or a counter in storage) on each request and compare. The current
   routing uses one id, `env.RELAY.idFromName('relay')`, for every path, but that has
   never been confirmed from inside the object.
2. Does the write from `publish` reach the storage the `wait` path reads? `persist`
   stores the promise in `this.pendingPersist` and `flush()` awaits it; confirm the
   await actually happens on every mutation path, including `deliver()`.
3. Is `alarm()` being invoked at all? `scheduleAlarm()` sets an alarm at most 60
   seconds out on every ensure; if `setAlarm` is failing silently, leases never sweep.
4. Whether `state.storage.put` of the whole snapshot is dropping writes under
   concurrency. The snapshot is a single key holding every item and queue; a
   last-writer-wins race between a publish and a pop would lose items exactly as seen.

## What is in the repo and safe

- `worker/src/relay-core.js`: framework-free core, atomic pop with a lease,
  skip-leased-and-defer-to-tail, purge of non-UUID ids.
- `worker/src/index.js`: Worker plus one Durable Object, awaited persistence,
  per-topic delivery, `/debug` and `/purge` behind the bearer token.
- `worker/test/`: core tests, a local http integration test, and topic-delivery tests
  covering topic isolation, reply routing and edge auth.
- `consumer/`: overlapping wait loop (single-slot successor), one-shot mode, reply CLI.
- `src/worker-reply.js`: the bot's reply loop, off unless WORKER_URL and WORKER_TOKEN
  are set.

## Note for whoever picks this up

`/purge` hung the Durable Object twice before the map-iteration bug was fixed, and
then still timed out on a 90 second client. Treat any new route that touches the
whole snapshot as suspect until it is measured on the live object with a large item
count.
