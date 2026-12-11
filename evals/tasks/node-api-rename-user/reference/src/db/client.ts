export interface User {
  id: number;
  name: string;
}

export interface Db {
  ping(): Promise<void>;
  listUsers(): Promise<User[]>;
  updateUserName(id: number, name: string): Promise<User | undefined>;
}

export function createMemoryDb(users: User[] = []): Db {
  return {
    async ping() {},
    async listUsers() {
      return users;
    },
    async updateUserName(id, name) {
      const user = users.find((candidate) => candidate.id === id);
      if (user) user.name = name;
      return user;
    },
  };
}
