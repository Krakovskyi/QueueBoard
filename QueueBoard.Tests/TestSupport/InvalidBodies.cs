namespace QueueBoard.Tests.TestSupport;

/// <summary>Invalid POST /api/tickets bodies covering every rejection rule, with the expected error code.</summary>
public static class InvalidBodies
{
    public const string Malformed = "malformed_request";
    public const string InvalidServiceType = "invalid_service_type";

    public const string MalformedMessage = "Некоректний запит: очікується JSON-об'єкт.";
    public const string InvalidServiceTypeMessage = "Невідомий тип послуги. Допустимо: Regular або Currency.";

    public static TheoryData<string, string> All => new()
    {
        // Empty / not JSON / JSON that is not an object -> malformed_request.
        { "", Malformed },
        { "   \r\n\t ", Malformed },
        { "serviceType=Currency", Malformed },
        { "Currency", Malformed },
        { "{", Malformed },
        { "{\"serviceType\":\"Currency\"", Malformed },
        { "{\"serviceType\":\"Currency\",}", Malformed },
        { "{\"serviceType\":\"Currency\"} {}", Malformed },
        { "{'serviceType':'Currency'}", Malformed },
        { "{\"serviceType\":\"Currency\" /* comment */}", Malformed },
        { "[]", Malformed },
        { "[{\"serviceType\":\"Currency\"}]", Malformed },
        { "\"Currency\"", Malformed },
        { "42", Malformed },
        { "null", Malformed },
        { "true", Malformed },

        // A JSON object, but serviceType missing / wrong type / wrong value / duplicated -> invalid_service_type.
        { "{}", InvalidServiceType },
        { "{\"windowId\":\"01\"}", InvalidServiceType },
        { "{\"ServiceType\":\"Currency\"}", InvalidServiceType },
        { "{\"serviceType\":null}", InvalidServiceType },
        { "{\"serviceType\":1}", InvalidServiceType },
        { "{\"serviceType\":0}", InvalidServiceType },
        { "{\"serviceType\":true}", InvalidServiceType },
        { "{\"serviceType\":false}", InvalidServiceType },
        { "{\"serviceType\":[]}", InvalidServiceType },
        { "{\"serviceType\":[\"Currency\"]}", InvalidServiceType },
        { "{\"serviceType\":{}}", InvalidServiceType },
        { "{\"serviceType\":{\"value\":\"Currency\"}}", InvalidServiceType },
        { "{\"serviceType\":\"\"}", InvalidServiceType },
        { "{\"serviceType\":\"1\"}", InvalidServiceType },
        { "{\"serviceType\":\"currency\"}", InvalidServiceType },
        { "{\"serviceType\":\"CURRENCY\"}", InvalidServiceType },
        { "{\"serviceType\":\"regular\"}", InvalidServiceType },
        { "{\"serviceType\":\"FX\"}", InvalidServiceType },
        { "{\"serviceType\":\" Currency\"}", InvalidServiceType },
        { "{\"serviceType\":\"Currency \"}", InvalidServiceType },
        { "{\"serviceType\":\"Currency\",\"serviceType\":\"Currency\"}", InvalidServiceType },
        { "{\"serviceType\":\"Regular\",\"serviceType\":\"Currency\"}", InvalidServiceType },
        { "{\"serviceType\":\"Currency\",\"windowId\":\"04\",\"serviceType\":null}", InvalidServiceType },
        { "{\"nested\":{\"serviceType\":\"Currency\"}}", InvalidServiceType },
    };
}
