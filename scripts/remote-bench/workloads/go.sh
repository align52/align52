set -eu
go mod init example.invalid/sandbox
cat > temp_test.go <<'GO'
package sandbox
import ("os"; "strings"; "testing")
func TestTempExecutable(t *testing.T) {
    exe, err := os.Executable()
    if err != nil || !strings.HasPrefix(exe, os.TempDir() + "/") {
        t.Fatalf("test executable %q, error %v", exe, err)
    }
    t.Log(exe)
}
GO
go test -count=1 -v ./...
