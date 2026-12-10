export interface User {
  id: number;
  name: string;
}

export interface Db {
  ping(): Promise<void>;
  listUsers(): Promise<User[]>;
  createUser(name: string): Promise<User>;
}

export function createMemoryDb(users: User[] = []): Db {
  const rows = [...users];
  return {
    async ping() {},
    async listUsers() {
      return rows;
    },
    async createUser(name) {
      const user = { id: Math.max(0, ...rows.map((row) => row.id)) + 1, name };
      rows.push(user);
      return user;
    },
  };
}
