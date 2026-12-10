export interface User {
  id: number;
  name: string;
}

export interface Db {
  ping(): Promise<void>;
  listUsers(): Promise<User[]>;
}

export function createMemoryDb(users: User[] = []): Db {
  return {
    async ping() {},
    async listUsers() {
      return users;
    },
  };
}
