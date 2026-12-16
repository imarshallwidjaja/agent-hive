# Local previews

The preview command runs in one process. Each invocation queues at most
40 files from one album, renders them in input order and exits. Closing the
command cancels the batch. A later invocation rebuilds it from the album.

Run `node check.ts` with Node 24.
