import { ByteSize, Option, Schema } from "effect";
import { expect, test } from "vite-plus/test";
import { fromWireInfo, toWireInfo, WireInfo } from "../src/rpc.ts";

test("FileSystem.Info bigint fields survive the JSON RPC codec exactly", () => {
  const value = 9_007_199_254_740_993n;

  const info = {
    type: "File" as const,
    mtime: Option.none<Date>(),
    atime: Option.none<Date>(),
    birthtime: Option.none<Date>(),
    dev: value,
    rdev: Option.some(value),
    ino: Option.some(value),
    mode: 0o644,
    nlink: Option.some(value),
    uid: Option.none<number>(),
    gid: Option.none<number>(),
    size: ByteSize.bytes(value),
    blksize: Option.some(ByteSize.bytes(value)),
    blocks: Option.some(value),
  };

  const encoded = Schema.encodeUnknownSync(WireInfo)(toWireInfo(info));

  expect(encoded).toMatchObject({
    dev: "9007199254740993",
    rdev: "9007199254740993",
    ino: "9007199254740993",
    nlink: "9007199254740993",
    size: "9007199254740993",
    blksize: "9007199254740993",
    blocks: "9007199254740993",
  });

  const roundTripped = fromWireInfo(Schema.decodeUnknownSync(WireInfo)(encoded));

  expect(roundTripped.dev).toBe(value);
  expect(Option.getOrThrow(roundTripped.ino)).toBe(value);
  expect(ByteSize.toBigInt(roundTripped.size)).toBe(value);
  expect(ByteSize.toBigInt(Option.getOrThrow(roundTripped.blksize))).toBe(value);
  expect(Option.getOrThrow(roundTripped.blocks)).toBe(value);
});
