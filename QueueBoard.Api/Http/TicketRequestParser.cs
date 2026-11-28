using System.Diagnostics.CodeAnalysis;
using System.Text.Json;
using System.Text.Unicode;
using QueueBoard.Api.Domain;

namespace QueueBoard.Api.Http;

/// <summary>
/// Reads and validates the body of POST /api/tickets without model binding:
/// bounded read (any or no Content-Type), then an explicit JSON object check with duplicate-key detection.
/// </summary>
public static class TicketRequestParser
{
    /// <summary>Largest accepted request body in bytes; anything larger is answered with 413.</summary>
    public const int MaxBodyBytes = 4096;

    private const string ServiceTypeProperty = "serviceType";

    private static readonly JsonDocumentOptions StrictJson = new()
    {
        AllowTrailingCommas = false,
        CommentHandling = JsonCommentHandling.Disallow,
        MaxDepth = 32,
    };

    /// <summary>
    /// Reads at most <see cref="MaxBodyBytes"/> bytes. Returns <c>null</c> when the declared Content-Length or the
    /// actual number of bytes exceeds the limit; the rest of an oversized body is never buffered.
    /// </summary>
    public static async Task<ReadOnlyMemory<byte>?> ReadBodyAsync(HttpRequest request, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        if (request.ContentLength > MaxBodyBytes)
        {
            return null;
        }

        var buffer = new byte[MaxBodyBytes + 1];
        var total = 0;
        while (total < buffer.Length)
        {
            var read = await request.Body.ReadAsync(buffer.AsMemory(total), cancellationToken);
            if (read == 0)
            {
                break;
            }

            total += read;
        }

        return total > MaxBodyBytes ? null : buffer.AsMemory(0, total);
    }

    /// <summary>
    /// Accepts only a JSON object whose top-level property <c>serviceType</c> occurs exactly once and is the exact
    /// (ordinal, case-sensitive) string <c>Regular</c> or <c>Currency</c>. Other properties are ignored.
    /// </summary>
    public static bool TryParse(ReadOnlyMemory<byte> body, out ServiceType serviceType, [NotNullWhen(false)] out ApiError? error)
    {
        serviceType = default;
        var utf8 = StripUtf8Bom(body);

        // The JSON reader does not validate UTF-8 inside names it never decodes, so check the whole body first.
        if (!Utf8.IsValid(utf8.Span))
        {
            error = ApiErrors.MalformedRequest;
            return false;
        }

        JsonDocument document;
        try
        {
            document = JsonDocument.Parse(utf8, StrictJson);
        }
        catch (JsonException)
        {
            error = ApiErrors.MalformedRequest;
            return false;
        }

        using (document)
        {
            if (document.RootElement.ValueKind != JsonValueKind.Object)
            {
                error = ApiErrors.MalformedRequest;
                return false;
            }

            JsonElement? value = null;
            var occurrences = 0;
            foreach (var property in document.RootElement.EnumerateObject())
            {
                if (property.NameEquals(ServiceTypeProperty))
                {
                    occurrences++;
                    value = property.Value;
                }
            }

            if (occurrences != 1 || value is not { ValueKind: JsonValueKind.String } text)
            {
                error = ApiErrors.InvalidServiceType;
                return false;
            }

            if (text.ValueEquals(nameof(ServiceType.Regular)))
            {
                serviceType = ServiceType.Regular;
            }
            else if (text.ValueEquals(nameof(ServiceType.Currency)))
            {
                serviceType = ServiceType.Currency;
            }
            else
            {
                error = ApiErrors.InvalidServiceType;
                return false;
            }
        }

        error = null;
        return true;
    }

    private static ReadOnlyMemory<byte> StripUtf8Bom(ReadOnlyMemory<byte> body) =>
        body.Span.StartsWith((ReadOnlySpan<byte>)[0xEF, 0xBB, 0xBF]) ? body[3..] : body;
}
