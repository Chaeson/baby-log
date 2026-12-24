package db.migration

import org.flywaydb.core.api.migration.BaseJavaMigration
import org.flywaydb.core.api.migration.Context

/**
 * Creates the restricted runtime login after the schema exists. H2 migration
 * tests intentionally record this version as a no-op; PostgreSQL performs the
 * role and grant changes in the same Flyway transaction.
 *
 * This migration is forward-only. Removing the role requires a later migration
 * after no running application task uses it.
 */
class V4__create_application_role : BaseJavaMigration() {
    override fun migrate(context: Context) {
        val connection = context.connection
        if (connection.metaData.databaseProductName != "PostgreSQL") return

        val username = context.configuration.placeholders["appDatabaseUsername"]
            ?: error("Flyway placeholder appDatabaseUsername is required for PostgreSQL")
        val password = context.configuration.placeholders["appDatabasePassword"]
            ?: error("Flyway placeholder appDatabasePassword is required for PostgreSQL")
        require(USERNAME.matches(username)) { "Invalid application database username" }
        require(PASSWORD.matches(password)) { "Application database password must be 20-128 alphanumeric characters" }

        val quotedUsername = "\"$username\""
        connection.createStatement().use { statement ->
            val exists = connection.prepareStatement("select exists(select 1 from pg_roles where rolname = ?)").use { query ->
                query.setString(1, username)
                query.executeQuery().use { result -> result.next() && result.getBoolean(1) }
            }
            val passwordLiteral = password.replace("'", "''")
            if (exists) statement.execute("alter role $quotedUsername login password '$passwordLiteral'")
            else statement.execute("create role $quotedUsername login password '$passwordLiteral'")

            statement.execute("grant connect on database ${quoteIdentifier(connection.catalog)} to $quotedUsername")
            statement.execute("grant usage on schema public to $quotedUsername")
            statement.execute("grant select, insert, update, delete on all tables in schema public to $quotedUsername")
            statement.execute("grant usage, select, update on all sequences in schema public to $quotedUsername")
            statement.execute("alter default privileges in schema public grant select, insert, update, delete on tables to $quotedUsername")
            statement.execute("alter default privileges in schema public grant usage, select, update on sequences to $quotedUsername")
        }
    }

    private fun quoteIdentifier(value: String) = "\"${value.replace("\"", "\"\"")}\""

    companion object {
        private val USERNAME = Regex("[a-z_][a-z0-9_]{0,62}")
        private val PASSWORD = Regex("[A-Za-z0-9]{20,128}")
    }
}
