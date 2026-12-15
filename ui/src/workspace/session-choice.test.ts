import test from 'node:test';
import assert from 'node:assert/strict';
import { launchPick, modelEfforts, modelList, nearestEffort, nearestPoint, sessionChoice, sliderPlace, switchModel } from './session-choice.ts';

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

test('a session started elsewhere gets what the agent there offers, and on the kept key the person’s own pick as chosen', () => {
  const remembered = {model:'two', effort:'high'};
  // Where the agent lists its models (an environment, or a sandbox whose agent has run): checked against that list.
  assert.deepEqual(launchPick(choices, remembered, {model:'one'}), {pick:{model:'one'}});
  assert.deepEqual(launchPick(choices, remembered, {}), {pick:{model:'two', effort:'high'}});
  assert.deepEqual(launchPick(choices, undefined, {model:'claude-made-up-9'}), {missing:'model'});
  assert.deepEqual(launchPick(choices, undefined, {model:'two', effort:'max'}), {missing:'effort'});
  // On the kept key as well, once the agent there lists models of its own.
  assert.deepEqual(launchPick(choices, undefined, {model:'claude-made-up-9'}, true), {missing:'model'});
  // A sandbox without the key whose agent lists none yet: as before, a picked model is not offered there.
  assert.deepEqual(launchPick(undefined, remembered, {model:'claude-made-up-9'}), {missing:'model'});
  assert.deepEqual(launchPick(undefined, remembered, {}), {pick:{}});
  // A new sandbox on the kept key, whose Claude Code lists no models yet: the person's pick goes as chosen, a model the
  // key may not have included (Claude Code refuses that one itself, at the first turn, and offers /model); nothing
  // remembered is added, and without a pick the agent takes its own default.
  for (const none of [undefined, {...choices, models:[]}]) {
    assert.deepEqual(launchPick(none, remembered, {model:'claude-made-up-9'}, true), {pick:{model:'claude-made-up-9'}});
    assert.deepEqual(launchPick(none, remembered, {model:'claude-made-up-9', effort:'high'}, true), {pick:{model:'claude-made-up-9', effort:'high'}});
    assert.deepEqual(launchPick(none, remembered, {}, true), {pick:{}});
  }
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
