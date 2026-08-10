import {
    pgTable,
    uuid,
    varchar,
    timestamp,
    boolean,
    text,
    pgEnum,
} from "drizzle-orm/pg-core";
import { usersTable } from "./user";


export const formStatusEnum = pgEnum('form_status_enum', ['DRAFT', 'PUBLISHED'])

export const formsTable = pgTable("forms", {
    id: uuid("id").primaryKey().defaultRandom(),

    title: varchar('title', { length: 55 }).notNull(),
    description: varchar('description', { length: 300 }),

    status: formStatusEnum('status').default('DRAFT').notNull(),

    createdBy: uuid('created_by').references(() => usersTable.id),

    createdAt: timestamp("created_at").defaultNow(),
    updatedAt: timestamp("updated_at").$onUpdate(() => new Date()),
})
