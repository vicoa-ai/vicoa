import { expect, test } from 'vitest';
import { pageFailure } from './failure';

test('a refused address of this computer is a server that is not running', () => {
  expect(pageFailure(-102, 'ERR_CONNECTION_REFUSED', 'http://localhost:3000/a')).toEqual({
    kind: 'not-running',
    title: 'Nothing is running at localhost:3000',
  });
});

test('a refused site says so', () => {
  expect(pageFailure(-102, 'ERR_CONNECTION_REFUSED', 'https://example.com')).toEqual({
    kind: 'failed',
    title: "Couldn't open example.com",
    reason: 'It refused the connection.',
  });
});

test('names the error it has no words for', () => {
  const certificate = pageFailure(-202, 'ERR_CERT_AUTHORITY_INVALID', 'https://a.dev');
  expect(certificate).toMatchObject({ reason: "Its certificate isn't valid (ERR_CERT_AUTHORITY_INVALID)." });
  expect(pageFailure(-501, 'ERR_INSECURE_RESPONSE', 'https://a.dev')).toMatchObject({
    reason: "The page didn't load (ERR_INSECURE_RESPONSE).",
  });
});
