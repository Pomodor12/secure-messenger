'use strict';
const assert=require('node:assert/strict');
const { withReaction, mergeHistory, updateMap }=require('./messageState.cjs');
const m=(id,rev=0,chat_id=1)=>({id,chat_id,reaction_revision:rev,reactions:{rev}});
const updates=new Map(),deleted=new Set([2]);
updateMap(updates,1,m(1,3));
updateMap(updates,1,m(1,1));
assert.equal(updates.get(1).reaction_revision,3);
assert.equal(withReaction(m(1,3),m(1,2)).reaction_revision,3);
assert.equal(withReaction(m(1,1),m(1,3)).reaction_revision,3);
const merged=mergeHistory([m(1,2),m(3,0),m(5,0,9)],[m(1,1),m(2),m(7,0,9)],1,deleted,updates,new Set([3]));
assert.deepEqual(merged.map(x=>[x.id,x.reaction_revision]),[[1,3],[3,0]]);
const tail=mergeHistory([m(1,3),m(3,0),m(5,0,9)],[m(1,1),m(2)],1,deleted,updates,new Set([3]));
assert.deepEqual(tail.map(x=>[x.id,x.reaction_revision]),[[1,3],[3,0]]);
assert.deepEqual(mergeHistory([], [m(2)],1,deleted,updates),[]);
assert.deepEqual(mergeHistory([m(3)],[],1,deleted,updates),[]); // deletion missed while offline
assert.deepEqual(mergeHistory([m(3)],[],1,deleted,updates,new Set([3])).map(x=>x.id),[3]);
console.log('PASS reaction revisions and stale history, tombstones, new messages and chat isolation');
