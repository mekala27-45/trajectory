import { AgentMap } from "./agent-map";

export const metadata = {
  title: "Agent map",
  description: "Trace handoffs, reported errors and costs through an embedded ATIF agent tree.",
};

export default function AgentsPage() {
  return <AgentMap />;
}
