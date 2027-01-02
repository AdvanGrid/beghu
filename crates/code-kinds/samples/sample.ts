#!/usr/bin/env node
import { readFile, type Stats } from "node:fs/promises";
import * as path from 'node:path';

/** What a file is. */
export interface Found<T extends object = {}> {
  readonly name: string;
  size?: number;
  load(at: number): Promise<T>;
}

type Kind = "file" | "folder" | `link-${string}`;
const MOST_FILES = 0xff;

export enum Level { Low = 1, High }

// A class with all its parts.
@sealed
export class Reader<T> extends Base implements Found<T> {
  static #count = 0;
  private readonly cache = new Map<string, T>();

  constructor(private root: string, public size = 10) {
    super();
  }

  get name(): string {
    return this.root;
  }

  async load(at: number): Promise<T> {
    const text = `read ${path.join(this.root, String(at))}
      const not = "code"; ${MOST_FILES}`;
    if (at > MOST_FILES && !this.cache.has(text)) throw new Error("too many\n");
    return JSON.parse(await readFile(text, { encoding: "utf8" })) as T;
  }

  private done = (ok: boolean): void => {
    Reader.#count += ok ? 1 : 0;
  };
}

export const first = <T,>(items: T[]): T | undefined => items[0];

function* walk(from = 1): Generator<number> {
  for (const step of [1, 2]) yield from + step;
}

namespace Names {
  export function short(name: string) {
    return name.replace(/^[a-z]+\//gi, "");
  }
}

declare module "virtual" {
  const value: unique symbol;
}

describe("Reader", () => {
  test("reads a file once", async () => {
    expect(await new Reader("/").load(1)).toEqual({ a: null });
  });
  it.each([1, 2])("reads %i", (n) => {
    expect(n).toBeTruthy();
  });
});
