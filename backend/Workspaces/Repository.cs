namespace Hive;

public sealed class Repository : IDisposable
{
    public string Root { get; }
    public string State { get; }
    public string Id { get; }
    public Files Files { get; }
    public SemaphoreSlim Mutations { get; } = new(1);
    public Metadata Metadata { get; }
    public Explorer Explorer { get; }
    public History History { get; }
    public Media Media { get; }
    public References References { get; }

    public Repository(string root, string state, ShellBridge shell)
    {
        Root = root;
        State = state;
        Id = Workspaces.IdFor(root);
        Files = new(root, state);
        Metadata = new(state);
        History = new(state);
        Explorer = new(this, shell);
        Media = new(this);
        References = new(this);
    }

    public void Dispose()
    {
        Files.Dispose();
        History.Dispose();
        Mutations.Dispose();
    }
}
