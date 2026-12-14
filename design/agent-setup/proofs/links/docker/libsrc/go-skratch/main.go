// three-line test of github.com/skratchdot/open-golang/open: open one address, print what came back
package main

import (
	"fmt"

	"github.com/skratchdot/open-golang/open"
)

func main() { fmt.Println("open.Run returned:", open.Run("https://example.com/a52?x=1&y=2")) }
