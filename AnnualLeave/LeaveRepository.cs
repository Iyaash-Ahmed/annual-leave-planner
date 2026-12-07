using System.Globalization;
using System.Reflection;
using Microsoft.Data.Sqlite;

namespace AnnualLeave;

/// <summary>
/// ADO.NET data access for the annual leave database (SQLite file in App_Data).
/// Table and column names match the original MySQL database: person, leave_event(person_id, leave_start, leave_end).
/// </summary>
public sealed class LeaveRepository
{
    private const string DbFormat = "yyyy-MM-dd HH:mm:ss";
    private const string JsonFormat = "yyyy-MM-dd'T'HH:mm:ss";
    private static readonly CultureInfo Inv = CultureInfo.InvariantCulture;

    private readonly string _connectionString;

    public LeaveRepository(string connectionString) => _connectionString = connectionString;

    // ---------- setup ----------

    public void Initialize()
    {
        using var con = Open();
        Exec(con, """
            CREATE TABLE IF NOT EXISTS person (
                id         TEXT PRIMARY KEY,
                first      TEXT,
                last       TEXT,
                department TEXT,
                jobtitle   TEXT,
                active     INTEGER NOT NULL DEFAULT 1
            );
            CREATE TABLE IF NOT EXISTS leave_event (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                person_id   TEXT,
                leave_start TEXT,
                leave_end   TEXT
            );
            CREATE INDEX IF NOT EXISTS ix_leave_event_person ON leave_event(person_id);
            """);

        var rows = Convert.ToInt64(Scalar(con, "SELECT (SELECT COUNT(*) FROM person) + (SELECT COUNT(*) FROM leave_event)"));
        if (rows > 0) return;

        var assembly = Assembly.GetExecutingAssembly();
        var resource = assembly.GetManifestResourceNames().FirstOrDefault(n => n.EndsWith("seed.sql", StringComparison.OrdinalIgnoreCase))
                       ?? throw new InvalidOperationException("Embedded seed.sql not found.");
        using var stream = assembly.GetManifestResourceStream(resource)!;
        using var reader = new StreamReader(stream);
        var sql = reader.ReadToEnd();

        using var tx = con.BeginTransaction();
        using (var cmd = con.CreateCommand())
        {
            cmd.Transaction = tx;
            cmd.CommandText = sql;
            cmd.ExecuteNonQuery();
        }
        tx.Commit();
    }

    // ---------- people ----------

    public List<PersonDto> GetPersons()
    {
        using var con = Open();
        using var cmd = con.CreateCommand();
        cmd.CommandText = "SELECT id, first, last, department, jobtitle, active FROM person ORDER BY first COLLATE NOCASE, last COLLATE NOCASE";
        using var r = cmd.ExecuteReader();
        var list = new List<PersonDto>();
        while (r.Read()) list.Add(ReadPerson(r));
        return list;
    }

    public PersonDto? GetPerson(string id)
    {
        using var con = Open();
        using var cmd = con.CreateCommand();
        cmd.CommandText = "SELECT id, first, last, department, jobtitle, active FROM person WHERE id = @id";
        cmd.Parameters.AddWithValue("@id", id);
        using var r = cmd.ExecuteReader();
        return r.Read() ? ReadPerson(r) : null;
    }

    public bool PersonExists(string id)
    {
        using var con = Open();
        return Convert.ToInt64(Scalar(con, "SELECT COUNT(*) FROM person WHERE id = @id", ("@id", id))) > 0;
    }

    public void InsertPerson(string id, PersonInput p)
    {
        using var con = Open();
        Exec(con, "INSERT INTO person (id, first, last, department, jobtitle, active) VALUES (@id, @first, @last, @dept, @job, @active)",
            ("@id", id), ("@first", Clean(p.First)), ("@last", Clean(p.Last)), ("@dept", Clean(p.Department)),
            ("@job", Clean(p.JobTitle)), ("@active", (p.Active ?? true) ? 1 : 0));
    }

    public void UpdatePerson(string id, PersonInput p)
    {
        using var con = Open();
        Exec(con, "UPDATE person SET first = @first, last = @last, department = @dept, jobtitle = @job, active = @active WHERE id = @id",
            ("@id", id), ("@first", Clean(p.First)), ("@last", Clean(p.Last)), ("@dept", Clean(p.Department)),
            ("@job", Clean(p.JobTitle)), ("@active", (p.Active ?? true) ? 1 : 0));
    }

    public int CountLeaveFor(string personId)
    {
        using var con = Open();
        return Convert.ToInt32(Scalar(con, "SELECT COUNT(*) FROM leave_event WHERE person_id = @p", ("@p", personId)));
    }

    public bool DeletePerson(string id)
    {
        using var con = Open();
        return Exec(con, "DELETE FROM person WHERE id = @id", ("@id", id)) > 0;
    }

    // ---------- leave ----------

    /// <summary>Valid leave periods that overlap [start, end).</summary>
    public List<EventDto> GetEvents(DateTime start, DateTime end)
    {
        using var con = Open();
        using var cmd = con.CreateCommand();
        cmd.CommandText = """
            SELECT id, person_id, leave_start, leave_end FROM leave_event
            WHERE leave_start IS NOT NULL AND leave_end IS NOT NULL AND leave_end > leave_start
              AND leave_start < @end AND leave_end > @start
            ORDER BY leave_start
            """;
        cmd.Parameters.AddWithValue("@start", start.ToString(DbFormat, Inv));
        cmd.Parameters.AddWithValue("@end", end.ToString(DbFormat, Inv));
        return ReadEvents(cmd);
    }

    /// <summary>Records carried over from the old database with a missing date or an end before the start.</summary>
    public List<EventDto> GetInvalidEvents()
    {
        using var con = Open();
        using var cmd = con.CreateCommand();
        cmd.CommandText = """
            SELECT id, person_id, leave_start, leave_end FROM leave_event
            WHERE leave_start IS NULL OR leave_end IS NULL OR leave_end <= leave_start
            ORDER BY id
            """;
        return ReadEvents(cmd);
    }

    public EventDto? GetEvent(int id)
    {
        using var con = Open();
        using var cmd = con.CreateCommand();
        cmd.CommandText = "SELECT id, person_id, leave_start, leave_end FROM leave_event WHERE id = @id";
        cmd.Parameters.AddWithValue("@id", id);
        return ReadEvents(cmd).FirstOrDefault();
    }

    /// <summary>Returns the first other valid leave period of the same person that overlaps [start, end), if any.</summary>
    public EventDto? FindOverlap(string personId, DateTime start, DateTime end, int? excludeId)
    {
        using var con = Open();
        using var cmd = con.CreateCommand();
        cmd.CommandText = """
            SELECT id, person_id, leave_start, leave_end FROM leave_event
            WHERE person_id = @p AND id <> @x
              AND leave_start IS NOT NULL AND leave_end IS NOT NULL AND leave_end > leave_start
              AND leave_start < @end AND leave_end > @start
            ORDER BY leave_start LIMIT 1
            """;
        cmd.Parameters.AddWithValue("@p", personId);
        cmd.Parameters.AddWithValue("@x", excludeId ?? -1);
        cmd.Parameters.AddWithValue("@start", start.ToString(DbFormat, Inv));
        cmd.Parameters.AddWithValue("@end", end.ToString(DbFormat, Inv));
        return ReadEvents(cmd).FirstOrDefault();
    }

    public EventDto InsertEvent(string personId, DateTime start, DateTime end)
    {
        using var con = Open();
        var id = Convert.ToInt32(Scalar(con,
            "INSERT INTO leave_event (person_id, leave_start, leave_end) VALUES (@p, @s, @e); SELECT last_insert_rowid();",
            ("@p", personId), ("@s", start.ToString(DbFormat, Inv)), ("@e", end.ToString(DbFormat, Inv))));
        return GetEvent(id)!;
    }

    public EventDto UpdateEvent(int id, string personId, DateTime start, DateTime end)
    {
        using var con = Open();
        Exec(con, "UPDATE leave_event SET person_id = @p, leave_start = @s, leave_end = @e WHERE id = @id",
            ("@id", id), ("@p", personId), ("@s", start.ToString(DbFormat, Inv)), ("@e", end.ToString(DbFormat, Inv)));
        return GetEvent(id)!;
    }

    public bool DeleteEvent(int id)
    {
        using var con = Open();
        return Exec(con, "DELETE FROM leave_event WHERE id = @id", ("@id", id)) > 0;
    }

    // ---------- helpers ----------

    /// <summary>Parses "2024-01-09", "2024-01-09T00:00:00" or "2024-01-09 00:00:00" to a date (time dropped).</summary>
    public static DateTime? ParseDate(string? value)
    {
        if (string.IsNullOrWhiteSpace(value)) return null;
        return DateTime.TryParse(value.Trim(), Inv, DateTimeStyles.None, out var d) ? d.Date : null;
    }

    public static string Display(string? isoDate) =>
        ParseDate(isoDate)?.ToString("d MMM yyyy", Inv) ?? "?";

    private SqliteConnection Open()
    {
        var con = new SqliteConnection(_connectionString);
        con.Open();
        return con;
    }

    private static int Exec(SqliteConnection con, string sql, params (string Name, object? Value)[] ps)
    {
        using var cmd = con.CreateCommand();
        cmd.CommandText = sql;
        foreach (var (name, value) in ps) cmd.Parameters.AddWithValue(name, value ?? DBNull.Value);
        return cmd.ExecuteNonQuery();
    }

    private static object? Scalar(SqliteConnection con, string sql, params (string Name, object? Value)[] ps)
    {
        using var cmd = con.CreateCommand();
        cmd.CommandText = sql;
        foreach (var (name, value) in ps) cmd.Parameters.AddWithValue(name, value ?? DBNull.Value);
        return cmd.ExecuteScalar();
    }

    private static List<EventDto> ReadEvents(SqliteCommand cmd)
    {
        using var r = cmd.ExecuteReader();
        var list = new List<EventDto>();
        while (r.Read())
        {
            list.Add(new EventDto(
                r.GetInt32(0),
                r.IsDBNull(1) ? "" : r.GetString(1),
                ToJson(r.IsDBNull(2) ? null : r.GetString(2)),
                ToJson(r.IsDBNull(3) ? null : r.GetString(3))));
        }
        return list;
    }

    private static PersonDto ReadPerson(SqliteDataReader r) => new(
        r.GetString(0),
        r.IsDBNull(1) ? "" : r.GetString(1),
        r.IsDBNull(2) ? "" : r.GetString(2),
        r.IsDBNull(3) ? "" : r.GetString(3),
        r.IsDBNull(4) ? "" : r.GetString(4),
        !r.IsDBNull(5) && r.GetInt64(5) != 0);

    private static string? ToJson(string? dbValue) => ParseDate(dbValue)?.ToString(JsonFormat, Inv);

    private static string Clean(string? s) => (s ?? "").Trim();
}
