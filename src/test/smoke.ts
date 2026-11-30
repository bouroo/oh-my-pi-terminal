import * as os from "os";
import { AcpClient } from "../acp";

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) {
    console.error("FAIL:", msg);
    process.exit(1);
  }
}

async function main() {
  const exe = process.env.OMP_PATH ?? "omp";
  const client = new AcpClient(exe, ["--no-tools", "acp"], os.tmpdir());
  const guard = setTimeout(() => {
    console.error("FAIL: smoke test timed out (180s)");
    client.dispose();
    process.exit(1);
  }, 180_000);

  let answer = "";
  client.on("update", (params: any) => {
    const u = params?.update;
    if (u?.sessionUpdate === "agent_message_chunk" && u.content?.type === "text") {
      answer += u.content.text;
    }
  });
  client.on("permission", (_req: unknown, respond: (o: any) => void) => {
    respond({ outcome: { outcome: "cancelled" } });
  });

  try {
    const init = await client.initialize();
    assert(init.agentInfo?.name === "omp", `expected agentInfo.name 'omp', got ${JSON.stringify(init.agentInfo)}`);
    console.log("initialize OK:", init.agentInfo.name, init.agentInfo.version);

    const { sessionId } = await client.newSession(os.tmpdir());
    assert(typeof sessionId === "string" && sessionId.length > 0, "session/new returned no sessionId");
    console.log("session/new OK:", sessionId);

    const result = await client.prompt(sessionId, [
      { type: "text", text: "Reply with exactly: pong. Do not use any tools." },
    ]);
    assert(result.stopReason === "end_turn", `expected stopReason end_turn, got ${result.stopReason}`);
    assert(/pong/i.test(answer), `expected answer to contain 'pong', got: ${answer.slice(0, 200)}`);
    console.log("session/prompt OK:", JSON.stringify(answer.trim().slice(0, 80)));

    let replay = "";
    const onReplay = (params: any) => {
      const u = params?.update;
      if (u?.sessionUpdate === "user_message_chunk" && u.content?.type === "text") replay += u.content.text;
      if (u?.sessionUpdate === "agent_message_chunk" && u.content?.type === "text") replay += u.content.text;
    };
    client.on("update", onReplay);
    await client.loadSession(os.tmpdir(), sessionId);
    client.off("update", onReplay);
    assert(/pong/i.test(replay), `expected session/load replay to contain 'pong', got: ${replay.slice(0, 200)}`);
    console.log("session/load OK: replayed", replay.length, "chars");
    console.log("PASS");
  } finally {
    clearTimeout(guard);
    client.dispose();
  }
}

main().catch((err) => {
  console.error("FAIL:", err?.message ?? err);
  process.exit(1);
});