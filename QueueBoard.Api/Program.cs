using System.Security.Cryptography;
using System.Text.Encodings.Web;
using System.Text.Json.Serialization;
using System.Text.Unicode;
using Microsoft.AspNetCore.Cors.Infrastructure;
using QueueBoard.Api.Domain;
using QueueBoard.Api.Http;

const string StandbyCorsPolicy = "StandbyReadiness";

var builder = WebApplication.CreateBuilder(args);

// Domain: one window configuration and one queue per process (in-memory, no database).
builder.Services.AddSingleton(WindowConfiguration.Default);
builder.Services.AddSingleton<QueueService>();

builder.Services.ConfigureHttpJsonOptions(options =>
{
    options.SerializerOptions.Converters.Add(new JsonStringEnumConverter());
    options.SerializerOptions.Encoder = JavaScriptEncoder.Create(UnicodeRanges.BasicLatin, UnicodeRanges.Cyrillic);
});

// CORS exists only for the static standby page calling GET /healthz. The policy is created only when
// Standby:Origin (env Standby__Origin) is set; without it no CORS headers are ever emitted.
builder.Services.AddCors();
builder.Services.AddOptions<CorsOptions>().Configure<IConfiguration>((cors, configuration) =>
{
    var origin = configuration["Standby:Origin"]?.Trim().TrimEnd('/');
    if (!string.IsNullOrEmpty(origin))
    {
        cors.AddPolicy(StandbyCorsPolicy, policy => policy.WithOrigins(origin).WithMethods(HttpMethods.Get));
    }
});

var app = builder.Build();

// Opaque marker created once per process; unchanged by demo reset.
var generation = Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(16));

// Create the queue now, so its first demo session id dates from process start rather than the first request.
app.Services.GetRequiredService<QueueService>();

if (!app.Environment.WebRootFileProvider.GetFileInfo("index.html").Exists)
{
    app.Logger.LogWarning(
        "wwwroot/index.html was not found, so the React UI is not served (the API still works). "
        + "Build it first: npm ci --prefix QueueBoard.Web, then npm run build --prefix QueueBoard.Web");
}

app.Use(async (context, next) =>
{
    if (context.Request.Path.StartsWithSegments("/api") || context.Request.Path.StartsWithSegments("/healthz"))
    {
        context.Response.Headers.CacheControl = "no-store";
    }

    await next(context);
});

// React build from wwwroot. No SPA fallback: unknown paths (including unknown /api/*) stay 404.
app.UseDefaultFiles();
app.UseStaticFiles(new StaticFileOptions
{
    OnPrepareResponse = context =>
    {
        if (string.Equals(context.File.Name, "index.html", StringComparison.OrdinalIgnoreCase))
        {
            context.Context.Response.Headers.CacheControl = "no-cache";
        }
    },
});

app.UseCors();

app.MapGet("/healthz", () => Results.Json(new HealthResponse(true, generation)))
    .RequireCors(StandbyCorsPolicy);

app.MapGet("/api/queue", (QueueService queue) => Results.Json(queue.GetSnapshot()));

app.MapPost("/api/tickets", async (HttpRequest request, QueueService queue, CancellationToken cancellationToken) =>
{
    var body = await TicketRequestParser.ReadBodyAsync(request, cancellationToken);
    if (body is not { } payload)
    {
        return Results.Json(ApiErrors.PayloadTooLarge, statusCode: StatusCodes.Status413PayloadTooLarge);
    }

    if (!TicketRequestParser.TryParse(payload, out var serviceType, out var error))
    {
        return Results.Json(error, statusCode: StatusCodes.Status400BadRequest);
    }

    return queue.Issue(serviceType) switch
    {
        TicketIssued issued => Results.Json(
            new IssueTicketResponse(issued.Ticket, issued.Queue),
            statusCode: StatusCodes.Status201Created),
        TicketRejected rejected => Results.Json(
            ApiErrors.For(rejected.Error),
            statusCode: StatusCodes.Status409Conflict),
        _ => throw new InvalidOperationException("Unknown issue outcome."),
    };
});

app.MapPost("/api/demo/reset", (QueueService queue) => Results.Json(queue.Reset()));

app.MapGet("/api/comparison", (WindowConfiguration windows) =>
    Results.Json(ComparisonResponse.From(StrategyComparison.Compare(windows, StrategyComparison.ReferenceOrder))));

app.Run();

/// <summary>Entry point; public so integration tests can host the app with WebApplicationFactory.</summary>
public partial class Program
{
}
