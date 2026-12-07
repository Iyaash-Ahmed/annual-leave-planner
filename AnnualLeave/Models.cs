namespace AnnualLeave;

/// <summary>A staff member. <see cref="Id"/> is the staff code (e.g. S001), or an ID card number in a private local copy.</summary>
public sealed record PersonDto(string Id, string First, string Last, string Department, string JobTitle, bool Active)
{
    public string Name => $"{First} {Last}".Trim();
}

public sealed record PersonInput(string? Id, string? First, string? Last, string? Department, string? JobTitle, bool? Active);

/// <summary>A leave period. <see cref="End"/> is exclusive (the day after the last day of leave), as in the original site.</summary>
public sealed record EventDto(int Id, string PersonId, string? Start, string? End);

public sealed record EventInput(string? PersonId, string? Start, string? End);
