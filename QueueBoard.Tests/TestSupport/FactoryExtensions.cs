using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.FileProviders;
using QueueBoard.Api.Domain;

namespace QueueBoard.Tests.TestSupport;

public static class FactoryExtensions
{
    /// <summary>Replaces the injected window configuration (test-only, no production flag involved).</summary>
    public static WebApplicationFactory<Program> WithWindows(this WebApplicationFactory<Program> factory, WindowConfiguration windows) =>
        factory.WithWebHostBuilder(builder => builder.ConfigureTestServices(services =>
        {
            services.RemoveAll<WindowConfiguration>();
            services.AddSingleton(windows);
        }));

    public static WebApplicationFactory<Program> WithStandbyOrigin(this WebApplicationFactory<Program> factory, string origin) =>
        factory.WithWebHostBuilder(builder => builder.UseSetting("Standby:Origin", origin));

    /// <summary>
    /// Points the test host's web root at a fixed fixture folder, independent of whether the React build exists.
    /// (A web root host setting is not honoured by minimal hosting, so the registered environment is adjusted
    /// before the static file middleware is created.)
    /// </summary>
    public static WebApplicationFactory<Program> WithWebRoot(this WebApplicationFactory<Program> factory, string webRoot) =>
        factory.WithWebHostBuilder(builder => builder.ConfigureTestServices(services =>
        {
            var environments = services
                .Where(d => d.ServiceType == typeof(IWebHostEnvironment))
                .Select(d => d.ImplementationInstance)
                .OfType<IWebHostEnvironment>()
                .Distinct()
                .ToList();
            Assert.NotEmpty(environments);
            foreach (var environment in environments)
            {
                environment.WebRootPath = webRoot;
                environment.WebRootFileProvider = new PhysicalFileProvider(webRoot);
            }
        }));
}
