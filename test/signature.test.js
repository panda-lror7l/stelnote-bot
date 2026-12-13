import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import test from "node:test";
import { hexToBytes, verifySignature } from "../src/discord.js";

function keyPair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const der = publicKey.export({ format: "der", type: "spki" });
  return { privateKey, publicKeyHex: der.subarray(der.length - 32).toString("hex") };
}

const encoder = new TextEncoder();

function signBody(privateKey, timestamp, body) {
  return sign(null, Buffer.concat([Buffer.from(timestamp, "utf8"), Buffer.from(body, "utf8")]), privateKey).toString("hex");
}

test("디스코드 서명이 맞으면 통과한다", async () => {
  const { privateKey, publicKeyHex } = keyPair();
  const body = JSON.stringify({ type: 1 });
  const timestamp = "1765632000";
  const ok = await verifySignature({
    publicKeyHex,
    signatureHex: signBody(privateKey, timestamp, body),
    timestamp,
    bodyBytes: encoder.encode(body),
  });
  assert.equal(ok, true);
});

test("본문이 한 글자라도 바뀌면 막는다", async () => {
  const { privateKey, publicKeyHex } = keyPair();
  const timestamp = "1765632000";
  const body = JSON.stringify({ type: 1 });
  const signatureHex = signBody(privateKey, timestamp, body);
  const ok = await verifySignature({
    publicKeyHex,
    signatureHex,
    timestamp,
    bodyBytes: encoder.encode(JSON.stringify({ type: 2 })),
  });
  assert.equal(ok, false);
});

test("다른 키로 만든 서명은 막는다", async () => {
  const first = keyPair();
  const second = keyPair();
  const timestamp = "1765632000";
  const body = "{}";
  const ok = await verifySignature({
    publicKeyHex: first.publicKeyHex,
    signatureHex: signBody(second.privateKey, timestamp, body),
    timestamp,
    bodyBytes: encoder.encode(body),
  });
  assert.equal(ok, false);
});

test("값이 비었거나 형식이 틀리면 막는다", async () => {
  const { privateKey, publicKeyHex } = keyPair();
  const body = "{}";
  const signatureHex = signBody(privateKey, "1", body);
  assert.equal(await verifySignature({ publicKeyHex: "", signatureHex, timestamp: "1", bodyBytes: encoder.encode(body) }), false);
  assert.equal(await verifySignature({ publicKeyHex, signatureHex: "", timestamp: "1", bodyBytes: encoder.encode(body) }), false);
  assert.equal(await verifySignature({ publicKeyHex, signatureHex, timestamp: "", bodyBytes: encoder.encode(body) }), false);
  assert.equal(await verifySignature({ publicKeyHex, signatureHex: "zz", timestamp: "1", bodyBytes: encoder.encode(body) }), false);
  assert.equal(await verifySignature({ publicKeyHex, signatureHex, timestamp: "1", bodyBytes: "not bytes" }), false);
  assert.equal(hexToBytes("abcd").length, 2);
  assert.equal(hexToBytes("abc"), null);
});
