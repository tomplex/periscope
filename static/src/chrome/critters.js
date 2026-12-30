// The critters of Settings → Tamagotchi. Clawd is the engine's own (critter/engine); the others
// come from their SVGs through build_critters.py.
export const CRITTERS = [
  { id: "clawd", name: "Clawd" },
  { id: "agy", name: "Agy" },
  { id: "codex", name: "Codex" },
  { id: "faradaysie", name: "Faradaysie" },
  { id: "nox", name: "Nox" },
  { id: "octocat", name: "Octocat" },
  { id: "scope", name: "Scope" },
];

// An id nobody knows (unset, or a critter since retired) is Clawd.
export function critterById(id) {
  return CRITTERS.find((c) => c.id === id) || CRITTERS[0];
}
