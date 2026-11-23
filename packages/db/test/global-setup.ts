// Creates ONE throwaway database per test project run and drops it afterwards.
import type { TestProject } from 'vitest/node';
import { createTestDatabase, dropTestDatabase } from '../src/testing';

declare module 'vitest' {
  export interface ProvidedContext {
    testDb: string;
  }
}

export default async function setup(project: TestProject) {
  const name = await createTestDatabase();
  project.provide('testDb', name);
  return async () => {
    await dropTestDatabase(name);
  };
}
