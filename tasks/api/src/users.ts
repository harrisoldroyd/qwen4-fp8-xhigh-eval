import type { User } from "./types.ts";
import type { UserRepository } from "./repositories.ts";
import { ConflictError, NotFoundError, ValidationError } from "./errors.ts";
import { newId, nowIso } from "./utils.ts";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export class UserService {
  private readonly users: UserRepository;
  private readonly pendingEmails = new Set<string>();

  constructor(users: UserRepository) {
    this.users = users;
  }

  async createUser(name: string, email: string): Promise<User> {
    const trimmedName = name?.trim();
    const normalizedEmail = email?.trim().toLowerCase();
    if (!trimmedName) throw new ValidationError("Name is required");
    if (!normalizedEmail || !EMAIL_PATTERN.test(normalizedEmail)) {
      throw new ValidationError("A valid email is required");
    }
    if (this.pendingEmails.has(normalizedEmail)) {
      throw new ConflictError("EMAIL_IN_USE", "An account with that email already exists");
    }
    this.pendingEmails.add(normalizedEmail);
    try {
      if (await this.users.findByEmail(normalizedEmail)) {
        throw new ConflictError("EMAIL_IN_USE", "An account with that email already exists");
      }
      const user: User = {
        id: newId("usr"),
        name: trimmedName,
        email: normalizedEmail,
        createdAt: nowIso(),
      };
      return await this.users.create(user);
    } finally {
      this.pendingEmails.delete(normalizedEmail);
    }
  }

  async getUser(id: string): Promise<User> {
    const user = await this.users.findById(id);
    if (!user) throw new NotFoundError("User");
    return user;
  }

  async findUser(id: string): Promise<User | null> {
    return this.users.findById(id);
  }
}
