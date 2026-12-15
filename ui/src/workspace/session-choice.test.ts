import test from 'node:test';
import assert from 'node:assert/strict';
import { launchPick, modelEfforts, modelList, nearestEffort, nearestPoint, sessionChoice, shownChoice, sliderPlace, switchModel } from './session-choice.ts';

const choices = {models:[{id:'one', label:'One'}, {id:'two', label:'Two', efforts:['low','high']}],
  efforts:['low','medium','high','max'], default_model:'one', default_effort:'medium', read:1};

test('a model supplies its own levels or inherits the agent levels', () => {
  assert.deepEqual(modelEfforts(choices, 'two'), ['low','high']);
  assert.deepEqual(modelEfforts(choices, 'one'), choices.efforts);
  assert.deepEqual(sessionChoice({read:1, models:[{id:'one',label:'One'}]}).levels, []);
});

test('implicit agent defaults are omitted, explicit picks and stored overrides travel', () => {
  assert.deepEqual(sessionChoice(choices).args, {});
  const unknownDefaults = {...choices, default_model:null, default_effort:null};
  assert.deepEqual(sessionChoice(unknownDefaults).args, {});
  assert.deepEqual(sessionChoice(unknownDefaults, {}, {model:'one'}).args, {model:'one'});
  assert.deepEqual(sessionChoice(choices, {effort:'high'}).args, {effort:'high'});
  assert.deepEqual(sessionChoice(choices, {}, {model:'one', effort:'medium'}).args, {model:'one', effort:'medium'});
  assert.deepEqual(sessionChoice(undefined, {model:'retired'}, {effort:'low'}).args, {});
});

test('a change of model keeps an offered level, prefers its available default and finds the nearest rank', () => {
  assert.equal(nearestEffort(['low','high'], 'max'), 'high');
  const current = sessionChoice(choices, {}, {effort:'max'});
  assert.equal(switchModel(choices, 'two', current, {}).effort, 'high');
  assert.equal(switchModel(choices, 'two', {...current, effort:'low'}, {}).effort, 'low');
  assert.equal(sessionChoice(choices, {}, switchModel(choices, 'one', {...current, effort:'retired'}, {})).effort, 'medium');
});

test('switching models cannot resurrect a saved effort over the newly applicable default', () => {
  const reading = {...choices, models:[...choices.models, {id:'three', label:'Three', efforts:['low','medium']}]};
  const saved = {model:'one', effort:'low'};
  const explicitlyHigh = {effort:'high'};
  const next = switchModel(reading, 'three', sessionChoice(reading, saved, explicitlyHigh), explicitlyHigh);
  const resolved = sessionChoice(reading, saved, next);
  assert.equal(resolved.effort, 'medium');
  assert.deepEqual(resolved.args, {model:'three'});
});

test('main models come first and More models opens when revealed or when one of them is chosen', () => {
  const reading = {...choices, models:[...choices.models, {id:'old', label:'Opus 4.1', more:true}]};
  assert.deepEqual(modelList(reading, false, 'one').main.map(m => m.id), ['one','two']);
  assert.equal(modelList(reading, false, 'one').open, false);
  assert.equal(modelList(reading, true, 'one').open, true);
  assert.equal(modelList(reading, false, 'old').open, true);
  assert.equal(modelList(choices, true, 'one').open, false);
});

test('a session started in another place: checked where the agent there lists models, as chosen where it lists none', () => {
  const remembered = {model:'two', effort:'high'};
  // Where the agent there lists its models (a sandbox or an environment whose agent has run): as today, a pick in the
  // list goes with what is remembered there where it fits, and a pick outside it is refused (model.ts keeps its words).
  assert.deepEqual(launchPick(choices, remembered, {model:'one'}), {pick:{model:'one'}});
  assert.deepEqual(launchPick(choices, remembered, {}), {pick:{model:'two', effort:'high'}});
  assert.deepEqual(launchPick(choices, undefined, {model:'claude-made-up-9'}), {missing:'model'});
  assert.deepEqual(launchPick(choices, remembered, {model:'claude-made-up-9'}), {missing:'model'});
  assert.deepEqual(launchPick(choices, undefined, {model:'two', effort:'max'}), {missing:'effort'});
  // No pick and nothing remembered: no model and no effort passed; the agent there takes its own default.
  assert.deepEqual(launchPick(choices, undefined, {}), {pick:{}});
  // Where it lists none yet: a new sandbox, with the kept key or without, the start after an agent was set up there
  // (model.ts passes the same pick to the same function), and an environment whose agent has not run: the pick goes as
  // chosen, model and effort, nothing remembered is added, and the agent says itself whether it can use it; no pick
  // passes nothing.
  for (const none of [undefined, {...choices, models:[]}]) {
    assert.deepEqual(launchPick(none, remembered, {model:'claude-made-up-9'}), {pick:{model:'claude-made-up-9'}});
    assert.deepEqual(launchPick(none, remembered, {model:'one', effort:'high'}), {pick:{model:'one', effort:'high'}});
    assert.deepEqual(launchPick(none, remembered, {effort:'max'}), {pick:{effort:'max'}});
    assert.deepEqual(launchPick(none, remembered, {}), {pick:{}});
    assert.deepEqual(launchPick(none, undefined, {}), {pick:{}});
  }
});

test('for a session in another place the sheet names only what is picked; where it starts, the list’s defaults', () => {
  const state = sessionChoice(choices);
  assert.deepEqual([state.model, state.effort], ['one', 'medium']);
  // Here: the defaults of this computer's list are what runs, and the keys name them.
  assert.deepEqual(shownChoice(state, {}, true), state);
  // In another place, nothing picked: the model's key says "Model" and the slider stands unchosen.
  const elsewhere = shownChoice(state, {}, false);
  assert.deepEqual([elsewhere.model, elsewhere.effort], [undefined, undefined]);
  assert.deepEqual(elsewhere.levels, state.levels);
  // What is picked is named.
  const picked = shownChoice(sessionChoice(choices, undefined, {model:'two'}), {model:'two'}, false);
  assert.deepEqual([picked.model, picked.effort], ['two', undefined]);
});

test('a place on the slider lands on the nearest point, the ends and beyond on the outer points', () => {
  assert.equal(sliderPlace(105, 100, 210), 0);
  assert.equal(sliderPlace(205, 100, 210), .5);
  assert.equal(sliderPlace(400, 100, 210), 1);
  assert.equal(nearestPoint(.5, 5), 2);
  assert.equal(nearestPoint(.62, 5), 2);
  assert.equal(nearestPoint(.63, 5), 3);
  assert.equal(nearestPoint(.4, 3), 1);
  assert.equal(nearestPoint(.9, 1), 0);
});
