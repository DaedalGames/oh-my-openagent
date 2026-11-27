import { afterEach, expect, test } from "bun:test"
import { B_ROW, createRemoteThreadFixture } from "./thread-remote-fixture"

const fixture = createRemoteThreadFixture()
afterEach(fixture.cleanup)

test("resuming an interrupted peer sends exactly one Stop-preserving request for its observed pause sequence", async () => {
  const account = fixture.account({
    liveState: { paused: true, pauseSeq: 2, holds: [{ kind: "session_hold", key: "interrupted-run" }] },
  })
  const { run } = fixture.surface(account.remote)
  const result = await run("thread_create", { thread: B_ROW.durable_id, resume: true, all_scope: true })
  const requests = account.sent.flatMap(({ rpc }) => rpc?.["type"] === "resume_session" ? [rpc] : [])
  expect({ result, requests }).toMatchObject({
    result: { kind: "ok" },
    requests: [{ type: "resume_session", expectedSeq: 2, unlessStopped: true }],
  })
})
