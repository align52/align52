// Loaded into this test's "align52 serve" alone. No agreement with the code
// under test about what a turn owns, where the work runs or which paths it sees.
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <malloc/malloc.h>
#include <pthread.h>
#include <stdarg.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/attr.h>
#include <sys/event.h>
#include <sys/mman.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <sys/uio.h>
#include <time.h>
#include <unistd.h>

#define WATCH(fn) __attribute__((used, section("__DATA,__interpose"))) \
    static const struct { const void *replacement, *original; } pair_##fn = { meter_##fn, fn }

typedef _Atomic uint64_t Count;
typedef struct { Count thread, files, dirs, bytes; } Row;
static struct {
    Count polls, longest, heap, blocks, rss, cuts, opens, entries;
    Row rows[128]; // row zero belongs to the main thread
} *book;
static char root[PATH_MAX];
static size_t length;
static uint64_t budget;
static _Thread_local Row *own;

static Row *row(void) {
    if (own) return own;
    uint64_t id;
    if (pthread_threadid_np(NULL, &id)) abort();
    for (int i = pthread_main_np() ? 0 : 1; i < 128; i++) {
        uint64_t zero = 0;
        if (atomic_compare_exchange_strong(&book->rows[i].thread, &zero, id))
            return own = &book->rows[i];
    }
    abort(); // losing a thread would be a false pass
}

// Resolve the actual descriptor, including openat and reads on a different
// thread. The private board database belongs to the service, not the corpus.
static int project(int fd) {
    if (!book || fd < 0) return 0;
    int saved = errno;
    char path[PATH_MAX];
    int ok = !fcntl(fd, F_GETPATH, path) && !strncmp(path, root, length)
        && (!path[length] || (path[length] == '/' && strncmp(path+length, "/.align52/", 10)
            && strcmp(path+length, "/.align52")));
    errno = saved;
    return ok;
}

static int opened(int fd) {
    if (project(fd)) {
        struct stat st;
        if (fstat(fd, &st)) abort();
        if (S_ISREG(st.st_mode)) {
            row()->files++;
            book->opens++;
        }
    }
    return fd;
}

#define MODE() int mode = 0; if (flags & O_CREAT) { \
    va_list ap; va_start(ap, flags); mode = va_arg(ap, int); va_end(ap); }
static int meter_open(const char *path, int flags, ...) {
    MODE();
    return opened(open(path, flags, mode));
}
WATCH(open);
static int meter_openat(int dir, const char *path, int flags, ...) {
    MODE();
    return opened(openat(dir, path, flags, mode));
}
WATCH(openat);

static ssize_t received(int fd, ssize_t n) {
    if (n > 0 && project(fd)) row()->bytes += n;
    return n;
}
static ssize_t meter_read(int fd, void *p, size_t n) {
    return received(fd, read(fd, p, n));
}
WATCH(read);
static ssize_t meter_pread(int fd, void *p, size_t n, off_t off) {
    return received(fd, pread(fd, p, n, off));
}
WATCH(pread);
static ssize_t meter_readv(int fd, const struct iovec *v, int n) {
    return received(fd, readv(fd, v, n));
}
WATCH(readv);

static DIR *listed(DIR *d) {
    if (d && project(dirfd(d))) row()->dirs++;
    return d;
}
static DIR *meter_opendir(const char *p) { return listed(opendir(p)); }
WATCH(opendir);
static DIR *meter_fdopendir(int fd) { return listed(fdopendir(fd)); }
WATCH(fdopendir);

// Once the old scan has proved the failure, give it EOF instead of
// letting it hash a terabyte. Never allow a truncated run to pass.
static int cut(DIR *d) {
    if (!project(dirfd(d))) return 0;
    if (book->opens < budget && ++book->entries <= 250000) return 0;
    book->cuts++;
    return 1;
}
static struct dirent *meter_readdir(DIR *d) {
    if (!cut(d)) return readdir(d);
    errno = 0;
    return NULL;
}
WATCH(readdir);
// The standard library may use either directory ABI.
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
static int meter_readdir_r(DIR *d, struct dirent *entry, struct dirent **out) {
    if (!cut(d)) return readdir_r(d, entry, out);
    *out = NULL;
    return 0;
}
WATCH(readdir_r);
#pragma clang diagnostic pop
static int meter_getattrlistbulk(int fd, void *attrs, void *p, size_t n, uint64_t flags) {
    if (project(fd)) row()->dirs++;
    return getattrlistbulk(fd, attrs, p, n, flags);
}
WATCH(getattrlistbulk);

// Count from the return of a reactor poll to entry to the next one.
// Registration-only calls must not split an uninterrupted run.
static int meter_kevent(int k, const struct kevent *changes, int nc,
                        struct kevent *events, int ne, const struct timespec *timeout) {
    static uint64_t last;
    int watch = book && ne > 0 && pthread_main_np();
    if (watch) {
        uint64_t span = clock_gettime_nsec_np(CLOCK_UPTIME_RAW) - last;
        if (last && span > book->longest) book->longest = span;
        malloc_statistics_t stats;
        malloc_zone_statistics(NULL, &stats);
        book->heap = stats.size_in_use;
        book->blocks = stats.blocks_in_use;
        struct rusage usage;
        if (getrusage(RUSAGE_SELF, &usage)) abort();
        book->rss = usage.ru_maxrss;
        book->polls++;
    }
    int result = kevent(k, changes, nc, events, ne, timeout);
    if (watch) last = clock_gettime_nsec_np(CLOCK_UPTIME_RAW);
    return result;
}
WATCH(kevent);

__attribute__((constructor)) static void start(void) {
    if (!getenv("PROOF_ROOT")) return;
    if (!realpath(getenv("PROOF_ROOT"), root)) abort();
    // Even if the harness itself is interrupted, no detached load survives.
    alarm(60);
    length = strlen(root);
    budget = strtoull(getenv("PROOF_BUDGET"), NULL, 10);
    int fd = open(getenv("PROOF_BOOK"), O_RDWR);
    if (fd < 0 || ftruncate(fd, sizeof(*book))) abort();
    book = mmap(NULL, sizeof(*book), PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
    if (book == MAP_FAILED) abort();
    close(fd);
    unsetenv("DYLD_INSERT_LIBRARIES");
    unsetenv("PROOF_ROOT");
    unsetenv("PROOF_BOOK");
    unsetenv("PROOF_BUDGET");
    row();
}
