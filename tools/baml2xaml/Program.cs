using ICSharpCode.BamlDecompiler;
using ICSharpCode.Decompiler;
using ICSharpCode.Decompiler.Metadata;
using System.Reflection.Metadata;
using System.Reflection.PortableExecutable;
using System.Resources;
using System.Xml.Linq;

// BAML→XAML companion tool for universal-asset-ripper's .NET audit branch.
//
// Usage: baml2xaml <outDir> <assembly>
//   1. Extracts every *.baml entry from the assembly's embedded `.g.resources`
//      (WPF compiled XAML) into <outDir>/baml/
//   2. Decompiles each BAML to XAML with ICSharpCode.BamlDecompiler into
//      <outDir>/xaml/ (type resolution against the owning assembly and its folder)
//   3. Writes per-entry failures to <outDir>/_errors.log (one line each)
//
// Exit code is 0 when the assembly was read, even if some entries failed —
// the caller reports counts honestly.
if (args.Length < 2)
{
    Console.Error.WriteLine("usage: baml2xaml <outDir> <assembly>");
    return 1;
}

var outDir = args[0];
var assemblyPath = args[1];

Directory.CreateDirectory(outDir);
var bamlDir = Path.Combine(outDir, "baml");
var xamlDir = Path.Combine(outDir, "xaml");
Directory.CreateDirectory(bamlDir);
Directory.CreateDirectory(xamlDir);

var errors = new List<string>();
int bamlCount = 0, xamlCount = 0;

using (var pe = new PEReader(File.OpenRead(assemblyPath)))
{
    var metadataReader = pe.GetMetadataReader();

    ManifestResource? gResources = null;
    foreach (var handle in metadataReader.ManifestResources)
    {
        var entry = metadataReader.GetManifestResource(handle);
        if (metadataReader.GetString(entry.Name).EndsWith(".g.resources", StringComparison.OrdinalIgnoreCase))
        {
            gResources = entry;
            break;
        }
    }

    if (gResources is null)
    {
        errors.Add("no .g.resources embedded resource (not a WPF assembly)");
    }
    else
    {
        // ECMA-335 II.24.32: ManifestResource.Offset is relative to the start of the
        // CLI resources blob (CLI header ResourcesDirectory RVA), NOT an image RVA on
        // its own. II.24.10: each entry is [4-byte length][data] — the payload
        // (.resources stream) starts after the size prefix.
        var resourcesRva = pe.PEHeaders.CorHeader!.ResourcesDirectory.RelativeVirtualAddress;
        var block = pe.GetSectionData(resourcesRva + (int)gResources.Value.Offset);
        var blob = block.GetReader();
        int length = blob.ReadInt32();
        byte[] payload = blob.ReadBytes(length);

        using var resourcesStream = new MemoryStream(payload);
        using var reader = new ResourceReader(resourcesStream);
        foreach (var entryObj in reader)
        {
            var entry = (System.Collections.DictionaryEntry)entryObj;
            var name = (string)entry.Key;
            if (!name.EndsWith(".baml", StringComparison.OrdinalIgnoreCase)) continue;
            if (entry.Value is not byte[] data) continue;

            bamlCount++;
            var bamlFile = Path.Combine(bamlDir, name.Replace('/', Path.DirectorySeparatorChar));
            Directory.CreateDirectory(Path.GetDirectoryName(bamlFile)!);
            File.WriteAllBytes(bamlFile, data);
        }
    }
}

if (bamlCount > 0)
{
    var settings = new BamlDecompilerSettings { ThrowOnAssemblyResolveErrors = false };
    var resolver = new UniversalAssemblyResolver(assemblyPath, throwOnError: false, ".NETFramework,Version=v4.8");
    resolver.AddSearchDirectory(Path.GetDirectoryName(Path.GetFullPath(assemblyPath))!);
    var decompiler = new XamlDecompiler(assemblyPath, resolver, settings);

    foreach (var baml in Directory.GetFiles(bamlDir, "*.baml", SearchOption.AllDirectories))
    {
        var dest = Path.Combine(xamlDir, Path.GetRelativePath(bamlDir, baml));
        dest = Path.ChangeExtension(dest, ".xaml");
        Directory.CreateDirectory(Path.GetDirectoryName(dest)!);
        try
        {
            using var fs = File.OpenRead(baml);
            var result = decompiler.Decompile(fs);
            result.Xaml.Save(dest);
            xamlCount++;
        }
        catch (Exception ex)
        {
            errors.Add($"{Path.GetRelativePath(bamlDir, baml)} :: {ex.GetType().Name}: {ex.Message}");
        }
    }
}

if (errors.Count > 0)
    File.WriteAllLines(Path.Combine(outDir, "_errors.log"), errors);

return 0;
