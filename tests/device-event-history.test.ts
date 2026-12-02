import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeSpec } from '../electron/protocol/spec';

const type = 'urn:miot-spec-v2:device:switch:0000A012:fixture:1';
function specification() {
  return {
    type,
    services: [
      {
        iid: 2,
        type: 'urn:miot-spec-v2:service:switch:0000780C:fixture:1',
        properties: [
          {
            iid: 1,
            type: 'urn:miot-spec-v2:property:on:00000006:fixture:1',
            format: 'bool',
            access: ['read', 'notify'],
          },
        ],
        events: [
          {
            iid: 1013,
            type: 'urn:miot-spec-v2:event:double-click:00005002:fixture:1',
            description: 'Double Click',
            arguments: [1],
          },
        ],
      },
    ],
  };
}

test('declared MIoT events retain service and argument identities without confusing properties', () => {
  const spec = normalizeSpec(specification(), 'fixture.switch.one', type);
  assert.deepEqual(spec.events, [
    {
      siid: 2,
      eiid: 1013,
      name: 'double-click',
      description: 'Double Click',
      service: 'switch',
      serviceDescription: 'switch',
      arguments: [1],
    },
  ]);
  assert.equal(spec.properties[0].piid, 1);
});

test('duplicate or invalid event identifiers cannot create ambiguous history sources', () => {
  const duplicate = specification();
  duplicate.services[0].events.push({ ...duplicate.services[0].events[0] });
  assert.throws(() => normalizeSpec(duplicate, 'fixture.switch.one', type));
  const invalid = specification();
  invalid.services[0].events[0].arguments = [0];
  assert.throws(() => normalizeSpec(invalid, 'fixture.switch.one', type));
});
