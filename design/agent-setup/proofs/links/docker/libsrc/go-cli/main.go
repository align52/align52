// three-line test of github.com/cli/browser: open one address, print what came back
package main

import (
	"fmt"

	"github.com/cli/browser"
)

func main() { fmt.Println("browser.OpenURL returned:", browser.OpenURL("https://example.com/a52?x=1&y=2")) }
