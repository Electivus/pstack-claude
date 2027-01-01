// Adds pstack's routing and the user's model sheet to the prompt of a session's
// own conversations. A subagent gets neither: its task comes from an agent that
// was already routed, and it cannot start subagents of its own.
import { pluginFile } from "@earendil-works/chord/plugins";
import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { defineExtension, section } from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins, SessionHarness, topLevel } from "@earendil-works/pi-roam/v1/worker/harness";
import { pstackPlugin } from "./plugin.ts";
import { promptText } from "./prompt.mjs";

const routingFile = pluginFile("routing.md");

export default defineFacet((host) => {
  contribute(host, pstackPlugin.id("prompt"), (part) => {
    const harness = part.registry(SessionHarness);
    const routing = section("pstack", async ({ conversationId }, context) => {
      const durable = harness.value?.durable;
      if (!durable || !(await topLevel({ conversationId, commit: durable.commit.bind(durable) }, context))) return undefined;
      return promptText({ routingFile });
    });
    part.contribute(HarnessPlugins, [defineExtension({ name: pstackPlugin.id("agent"), sections: [routing] })]);
  });
});
