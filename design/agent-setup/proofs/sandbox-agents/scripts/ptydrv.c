/* Shows an agent's interface under a pty: runs a command, sends timed keys, answers terminal queries, records raw output. */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <pty.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

/* usage: ptydrv OUTFILE TOTAL_MS STEPS -- cmd args...
   STEPS: "ms:hex,ms:hex" (wait ms after the previous step, then send the hex bytes); "-" for none.
   Prints "PTYDRV exit=<code|sig|killed> first_output_ms=<n> elapsed_ms=<n>" on stdout. */
static long now_ms(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return t.tv_sec * 1000L + t.tv_nsec / 1000000L;
}
static int hexv(char c) { return c <= '9' ? c - '0' : (c | 32) - 'a' + 10; }

int main(int argc, char **argv) {
  if (argc < 6) return 2;
  const char *outfile = argv[1];
  long total = atol(argv[2]);
  char *steps = strdup(argv[3]);
  struct winsize ws = {40, 120, 0, 0};
  int master;
  pid_t pid = forkpty(&master, NULL, NULL, &ws);
  if (pid < 0) { perror("forkpty"); return 2; }
  if (pid == 0) {
    setenv("TERM", "xterm-256color", 1);
    execvp(argv[5], argv + 5);
    perror("exec");
    _exit(127);
  }
  int out = open(outfile, O_WRONLY | O_CREAT | O_TRUNC, 0644);
  long start = now_ms(), first = -1, next_at = -1;
  char *sp = NULL, *step = strcmp(steps, "-") ? strtok_r(steps, ",", &sp) : NULL;
  if (step) next_at = start + atol(step);
  char buf[65536], tail[64] = "";
  int status = 0, done = 0;
  while (!done) {
    long now = now_ms();
    if (now - start >= total) break;
    if (step && now >= next_at) {
      char *h = strchr(step, ':');
      if (h) for (h++; h[0] && h[1]; h += 2) { char c = (char)(hexv(h[0]) * 16 + hexv(h[1])); write(master, &c, 1); }
      step = strtok_r(NULL, ",", &sp);
      if (step) next_at = now + atol(step);
    }
    struct pollfd p = {master, POLLIN, 0};
    int r = poll(&p, 1, 50);
    if (r > 0) {
      ssize_t n = read(master, buf, sizeof buf - 1);
      if (n <= 0) { done = 1; break; }
      if (first < 0) first = now_ms() - start;
      write(out, buf, n);
      buf[n] = 0;
      /* answer the queries a real terminal would answer */
      char joined[sizeof tail + sizeof buf];
      size_t tl = strlen(tail);
      memcpy(joined, tail, tl);
      memcpy(joined + tl, buf, n + 1);
      if (memmem(joined, tl + n, "\033[6n", 4)) write(master, "\033[1;1R", 6);
      if (memmem(joined, tl + n, "\033[c", 3) || memmem(joined, tl + n, "\033[0c", 4)) write(master, "\033[?62;c", 7);
      if (memmem(joined, tl + n, "\033]11;?", 6)) write(master, "\033]11;rgb:0000/0000/0000\033\\", 25);
      if (memmem(joined, tl + n, "\033]10;?", 6)) write(master, "\033]10;rgb:ffff/ffff/ffff\033\\", 25);
      if (memmem(joined, tl + n, "\033[?u", 4)) write(master, "\033[?0u", 5);
      size_t keep = (size_t)n < 8 ? (size_t)n : 8;
      memcpy(tail, buf + n - keep, keep);
      tail[keep] = 0;
    }
    if (waitpid(pid, &status, WNOHANG) == pid) { done = 2; }
  }
  long elapsed = now_ms() - start;
  if (done == 2 || (done == 1 && waitpid(pid, &status, 0) == pid)) {
    if (WIFEXITED(status)) printf("PTYDRV exit=%d", WEXITSTATUS(status));
    else printf("PTYDRV exit=signal%d", WTERMSIG(status));
  } else {
    kill(pid, SIGTERM);
    usleep(300000);
    kill(pid, SIGKILL);
    printf("PTYDRV exit=still-running-killed");
  }
  printf(" first_output_ms=%ld elapsed_ms=%ld\n", first, elapsed);
  return 0;
}
