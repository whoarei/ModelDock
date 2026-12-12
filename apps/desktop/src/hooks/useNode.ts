import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import type { Node, Snapshot, Plugin } from "../types";

export function useNode(onError: (error: unknown) => void) {
  const [nodeId, setNodeId] = useState("local");
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [nodes, setNodes] = useState<Node[]>([
    { id: "local", name: "本机", kind: "local" },
  ]);
  const current = useRef(nodeId);
  current.current = nodeId;
  const catalogs = useRef(new Map<string, Plugin[]>());
  const inFlight = useRef(new Set<string>());
  const refreshAgain = useRef(new Set<string>());
  async function refresh(force = true) {
    const id = current.current;
    if (inFlight.current.has(id)) {
      if (force) refreshAgain.current.add(id);
      return;
    }
    inFlight.current.add(id);
    try {
      const cached = new Map(
        (catalogs.current.get(id) || []).map((p) => [p.id, p]),
      );
      const response = await api("state", {
        node_id: id,
        known_plugins: Object.fromEntries(
          [...cached].map(([key, p]) => [key, p.digest]),
        ),
      });
      if (current.current !== id) return;
      const plugins = response.plugins.map((p) => {
        if (!("cached" in p)) return p;
        const known = cached.get(p.id);
        if (!known || known.digest !== p.digest)
          throw new Error("插件目录已变化，请刷新");
        return known;
      });
      catalogs.current.set(id, plugins);
      setSnapshot({ ...response, plugins });
      setNodes(response.nodes);
    } catch (e) {
      if (current.current === id) onError(e);
    } finally {
      inFlight.current.delete(id);
      if (refreshAgain.current.delete(id) && current.current === id)
        void refresh(false);
    }
  }
  useEffect(() => {
    setSnapshot(null);
    void refresh();
    const timer = setInterval(
      () => void refresh(false),
      nodeId === "local" ? 1800 : 4000,
    );
    return () => clearInterval(timer);
  }, [nodeId]);
  return {
    nodeId,
    setNodeId,
    nodes,
    snapshot: snapshot?.node.id === nodeId ? snapshot : null,
    refresh,
  };
}
