'use strict';
// A database revision, not network arrival order, determines the newest reactions.
const revision = value => Number.isSafeInteger(value?.reaction_revision) && value.reaction_revision >= 0 ? value.reaction_revision : 0;
function withReaction(message, update) {
  if (!update || revision(update) < revision(message)) return message;
  return { ...message, reactions: update.reactions, reaction_revision: revision(update) };
}
function mergeHistory(current, history, chatId, deleted, updates, recentIds = new Set()) {
  const prior = new Map(current.filter(m => m.chat_id===chatId).map(m => [m.id,m]));
  const valid = history.filter(m => m.chat_id===chatId && !deleted.has(m.id));
  const result = valid.map(m => {
    const old = prior.get(m.id);
    let next = old && revision(old)>revision(m) ? withReaction(m,old) : m;
    const update = updates.get(m.id);
    if (update) next = withReaction(next, update);
    return next;
  });
  const lastId = Math.max(0,...history.filter(m=>m.chat_id===chatId).map(m=>m.id));
  const ids = new Set(result.map(m=>m.id));
  for (const [id,m] of prior) if (!ids.has(id) && recentIds.has(id) && id>lastId && !deleted.has(id)) result.push(withReaction(m,updates.get(id)));
  return result.sort((a,b)=>a.id-b.id);
}
function updateMap(updates, id, update) {
  if (!updates.has(id) || revision(update)>=revision(updates.get(id))) updates.set(id,update);
}
module.exports={revision,withReaction,mergeHistory,updateMap};
