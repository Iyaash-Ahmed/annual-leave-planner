using AnnualLeave;

// Annual Leave Planner — rebuild of the old annualleave.gaafudhaalu.gov.mv site.
// Data lives in App_Data/annualleave.db (SQLite). It is created and filled from Data/seed.sql on first run.

var builder = WebApplication.CreateBuilder(args);

var dataDir = Path.Combine(builder.Environment.ContentRootPath, "App_Data");
Directory.CreateDirectory(dataDir);
var dbPath = Path.Combine(dataDir, "annualleave.db");
builder.Services.AddSingleton(new LeaveRepository($"Data Source={dbPath}"));

var app = builder.Build();

var repo = app.Services.GetRequiredService<LeaveRepository>();
repo.Initialize();

app.UseDefaultFiles();
app.UseStaticFiles();

var api = app.MapGroup("/api");

api.MapGet("/config", (IConfiguration cfg) => Results.Ok(new
{
    organisation = cfg["App:Organisation"] ?? "Government Services Centre - Gaafu Dhaalu Atoll",
    organisationDv = cfg["App:OrganisationDhivehi"] ?? "",
    entitlementDays = cfg.GetValue("App:AnnualEntitlementDays", 30),
    weekendDays = cfg.GetSection("App:WeekendDays").Get<int[]>() ?? new[] { 5, 6 }
}));

// ---------- staff ----------

api.MapGet("/persons", () => Results.Ok(repo.GetPersons()));

api.MapPost("/persons", (PersonInput input) =>
{
    var id = (input.Id ?? "").Trim().ToUpperInvariant();
    if (id.Length == 0) return Results.BadRequest(new { message = "Staff ID (ID card number) is required." });
    if (string.IsNullOrWhiteSpace(input.First) && string.IsNullOrWhiteSpace(input.Last))
        return Results.BadRequest(new { message = "Enter the staff member's name." });
    if (repo.PersonExists(id)) return Results.Conflict(new { message = $"Staff ID {id} already exists." });
    repo.InsertPerson(id, input);
    return Results.Ok(repo.GetPerson(id));
});

api.MapPut("/persons/{id}", (string id, PersonInput input) =>
{
    if (!repo.PersonExists(id)) return Results.NotFound(new { message = "Staff member not found." });
    if (string.IsNullOrWhiteSpace(input.First) && string.IsNullOrWhiteSpace(input.Last))
        return Results.BadRequest(new { message = "Enter the staff member's name." });
    repo.UpdatePerson(id, input);
    return Results.Ok(repo.GetPerson(id));
});

api.MapDelete("/persons/{id}", (string id) =>
{
    var leave = repo.CountLeaveFor(id);
    if (leave > 0)
        return Results.Conflict(new { message = $"This staff member has {leave} leave record(s). Delete those first, or untick Active to hide them." });
    return repo.DeletePerson(id) ? Results.NoContent() : Results.NotFound(new { message = "Staff member not found." });
});

// ---------- leave ----------

api.MapGet("/events", (string? start, string? end) =>
{
    var from = LeaveRepository.ParseDate(start) ?? new DateTime(DateTime.Today.Year, 1, 1);
    var to = LeaveRepository.ParseDate(end) ?? from.AddYears(1);
    return Results.Ok(repo.GetEvents(from, to));
});

api.MapGet("/events/invalid", () => Results.Ok(repo.GetInvalidEvents()));

api.MapPost("/events", (EventInput input) => SaveEvent(null, input));

api.MapPut("/events/{id:int}", (int id, EventInput input) => SaveEvent(id, input));

api.MapDelete("/events/{id:int}", (int id) =>
    repo.DeleteEvent(id) ? Results.NoContent() : Results.NotFound(new { message = "Leave record not found." }));

app.Run();

IResult SaveEvent(int? id, EventInput input)
{
    var personId = (input.PersonId ?? "").Trim().ToUpperInvariant();
    var start = LeaveRepository.ParseDate(input.Start);
    var end = LeaveRepository.ParseDate(input.End); // exclusive: the day after the last day of leave

    if (!repo.PersonExists(personId)) return Results.BadRequest(new { message = "Choose a staff member." });
    if (start is null || end is null) return Results.BadRequest(new { message = "First day and last day are required." });
    if (end.Value <= start.Value) return Results.BadRequest(new { message = "The last day must be on or after the first day." });
    if ((end.Value - start.Value).TotalDays > 366) return Results.BadRequest(new { message = "A single leave period cannot be longer than a year." });
    if (id.HasValue && repo.GetEvent(id.Value) is null) return Results.NotFound(new { message = "Leave record not found." });

    var clash = repo.FindOverlap(personId, start.Value, end.Value, id);
    if (clash is not null)
    {
        var lastDay = LeaveRepository.ParseDate(clash.End)?.AddDays(-1).ToString("yyyy-MM-dd");
        return Results.Conflict(new
        {
            message = $"Overlaps existing leave {LeaveRepository.Display(clash.Start)} – {LeaveRepository.Display(lastDay)}."
        });
    }

    var saved = id.HasValue
        ? repo.UpdateEvent(id.Value, personId, start.Value, end.Value)
        : repo.InsertEvent(personId, start.Value, end.Value);
    return Results.Ok(saved);
}
