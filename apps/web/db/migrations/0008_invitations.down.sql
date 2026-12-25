-- Manual rollback for 0008_invitations (not applied by the migrator). Removes only the table this migration added.
DROP TABLE IF EXISTS "invitations";
