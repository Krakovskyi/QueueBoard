using System.Text;
using QueueBoard.Api.Domain;
using QueueBoard.Api.Http;
using QueueBoard.Tests.TestSupport;

namespace QueueBoard.Tests.Http;

/// <summary>T05: strict request validation, tested directly on the parser used by the endpoint.</summary>
public class TicketRequestParserTests
{
    [Theory]
    [Trait("Spec", "T05")]
    [MemberData(nameof(InvalidBodies.All), MemberType = typeof(InvalidBodies))]
    public void T05_invalid_body_is_rejected_with_exact_code(string body, string expectedCode)
    {
        var ok = TicketRequestParser.TryParse(Encoding.UTF8.GetBytes(body), out _, out var error);

        Assert.False(ok);
        Assert.NotNull(error);
        Assert.Equal(expectedCode, error.Code);
        Assert.Equal(
            expectedCode == InvalidBodies.Malformed ? InvalidBodies.MalformedMessage : InvalidBodies.InvalidServiceTypeMessage,
            error.Message);
    }

    [Theory]
    [InlineData("{\"serviceType\":\"Regular\"}", ServiceType.Regular)]
    [InlineData("{\"serviceType\":\"Currency\"}", ServiceType.Currency)]
    [InlineData(" \n{ \"serviceType\" : \"Currency\" }\n ", ServiceType.Currency)]
    [InlineData("{\"serviceType\":\"Regular\",\"windowId\":\"05\"}", ServiceType.Regular)]
    [InlineData("{\"windowId\":\"02\",\"serviceType\":\"Currency\",\"extra\":[1,{\"a\":null}]}", ServiceType.Currency)]
    [InlineData("{\"serviceType\":\"Curr\\u0065ncy\"}", ServiceType.Currency)]
    public void Valid_body_is_accepted_and_extra_properties_are_ignored(string body, ServiceType expected)
    {
        var ok = TicketRequestParser.TryParse(Encoding.UTF8.GetBytes(body), out var serviceType, out var error);

        Assert.True(ok);
        Assert.Null(error);
        Assert.Equal(expected, serviceType);
    }

    [Fact]
    public void Utf8_byte_order_mark_is_tolerated()
    {
        byte[] body = [0xEF, 0xBB, 0xBF, .. Encoding.UTF8.GetBytes("{\"serviceType\":\"Regular\"}")];

        Assert.True(TicketRequestParser.TryParse(body, out var serviceType, out _));
        Assert.Equal(ServiceType.Regular, serviceType);
    }

    [Fact]
    public void Invalid_utf8_is_malformed()
    {
        byte[] body = [(byte)'{', (byte)'"', 0xC3, 0x28, (byte)'"', (byte)':', (byte)'1', (byte)'}'];

        Assert.False(TicketRequestParser.TryParse(body, out _, out var error));
        Assert.Equal(InvalidBodies.Malformed, error?.Code);
    }

    [Fact]
    public void Deeply_nested_json_is_malformed_not_a_crash()
    {
        var body = new string('[', 200) + new string(']', 200);

        Assert.False(TicketRequestParser.TryParse(Encoding.UTF8.GetBytes(body), out _, out var error));
        Assert.Equal(InvalidBodies.Malformed, error?.Code);
    }
}
