import { emptyTree, pathTo, moveFrom, childFor, gameAt, START_FEN } from './variationTree';

function play(root, id, san) {
  const next = childFor(root.nodes, id, san);
  expect(next).not.toBeNull();
  return { nodes: root.nodes, id: next };
}

test('children keep every line reachable; pathTo walks the parent chain', () => {
  const root = emptyTree();
  let { nodes, id } = play(root, 0, 'e4');
  ({ nodes, id } = play(root, id, 'e5'));
  ({ nodes, id } = play(root, id, 'Nf3'));

  const mainIds = pathTo(nodes, id);
  expect(mainIds.length).toBe(3);
  expect(mainIds.map((n) => nodes[n].san)).toEqual(['e4', 'e5', 'Nf3']);

  // 2.Nc3 is a variation from the same node as 2.Nf3.
  const nc3 = childFor(nodes, mainIds[1], 'Nc3');
  expect(nc3).not.toBeNull();
  expect(pathTo(nodes, nc3).map((n) => nodes[n].san)).toEqual(['e4', 'e5', 'Nc3']);
  expect(nodes[mainIds[1]].children.map((c) => nodes[c].san)).toEqual(['Nf3', 'Nc3']);
});

test('replaying the same move reuses the node; illegal SAN is null', () => {
  const root = emptyTree();
  let { nodes, id } = play(root, root.pointer, 'e4');
  ({ nodes, id } = play(root, id, 'c5'));
  const before = nodes.length;
  const restarted = emptyTree();

  expect(pathTo(nodes, 1)).toEqual([1]);
  expect(childFor(restarted.nodes, restarted.pointer, 'e4')).toBe(1);
  expect(nodes.length).toBe(before);
  expect(childFor(nodes, 0, 'Ke2')).toBeNull();
  expect(moveFrom(nodes, 0, 'Ke2')).toBeNull();

  const probe = moveFrom(nodes, 0, 'e4');
  expect(probe.from).toBe('e2');
  expect(probe.to).toBe('e4');
  expect(probe.fen).toBe(nodes[1].fen);
  expect(gameAt(nodes, pathTo(nodes, 1)).fen()).toBe(nodes[1].fen);
  expect(emptyTree().nodes[0].fen).toBe(START_FEN);
  expect(pathTo(nodes, 0)).toEqual([]);
});
