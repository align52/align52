// macOS. Count successful file opens and logical transfers by class, never log paths/data.
// Compiled twice: a Node sampler, and a dyld interposer for our own release child.
#ifdef SAMPLER
#include <node_api.h>
#include <libproc.h>
#include <mach/mach_time.h>
static napi_value cpu(napi_env env, napi_callback_info info) {
    napi_value pid, result, v;
    size_t n = 1;
    int p;
    napi_get_cb_info(env,info,&n,&pid,NULL,NULL);
    napi_get_value_int32(env,pid,&p);
    struct rusage_info_v2 r;
    if (proc_pid_rusage(p,RUSAGE_INFO_V2,(rusage_info_t*)&r)) {
        napi_throw_error(env,NULL,"proc_pid_rusage failed");
        return NULL;
    }
    mach_timebase_info_data_t t;
    mach_timebase_info(&t);
    double f = (double)t.numer/t.denom/1e6;
    double values[]={r.ri_user_time*f,r.ri_system_time*f,r.ri_diskio_bytesread,r.ri_diskio_byteswritten};
    napi_create_array_with_length(env,4,&result);
    for(int i=0;i<4;i++){
        napi_create_double(env,values[i],&v);
        napi_set_element(env,result,i,v);
    }
    return result;
}
NAPI_MODULE_INIT() {
    napi_value fn;
    napi_create_function(env,"cpu",NAPI_AUTO_LENGTH,cpu,NULL,&fn);
    return fn;
}
#else
#include <sys/mman.h>
#include <stdatomic.h>
#include <unistd.h>
#include <fcntl.h>
#include <stdarg.h>
#include <stdlib.h>
#include <string.h>
#include <pthread.h>
#include <sys/stat.h>
#include <errno.h>
#include <dirent.h>
static _Atomic unsigned long long *meter;
static _Atomic int group[65536];
enum { INDEX=1, NOTES, RECORD, MEDIA, ANSWER, LOGS, DB, WAL, LOCK, KIT, OTHER, DIRS };
enum { OPEN, READ, WRITE, MAINOPEN, MAINREAD, MAINWRITE };
__attribute__((constructor)) static void init(void) {
    if (!getenv("PERF_METER")) return;
    unsetenv("DYLD_INSERT_LIBRARIES");
    unsetenv("PERF_METER");
    void *p=mmap(NULL,4096,PROT_WRITE|PROT_READ,MAP_SHARED,3,0);
    if(p==MAP_FAILED) _exit(92);
    close(3);
    meter=p;
    meter[0]=1;
}
static void add(int g,int which,ssize_t n) {
    if(meter && g && n>0) {
        atomic_fetch_add_explicit(&meter[g*6+which],n,memory_order_relaxed);
        if(pthread_main_np()) atomic_fetch_add_explicit(&meter[g*6+which+3],n,memory_order_relaxed);
    }
}
static int kind(const char *p){
    if(strstr(p,"/pages/index.json"))return INDEX;
    if(strstr(p,"/pages/notes.json"))return NOTES;
    if(strstr(p,"/record/"))return RECORD;
    if(strstr(p,"/pages/files/"))return MEDIA;
    if(strstr(p,"/pages/answers"))return ANSWER;
    if(strstr(p,".jsonl"))return LOGS;
    if(strstr(p,"core.db-"))return WAL;
    if(strstr(p,"core.db"))return DB;
    if(strstr(p,".lock"))return LOCK;
    if(strstr(p,"kit")||strstr(p,".css"))return KIT;
    return OTHER;
}
static int opened(int fd,const char *path){
    if(meter && (unsigned)fd<65536) {
        int saved=errno;
        struct stat st;
        int g=fstat(fd,&st)?0:S_ISREG(st.st_mode)?kind(path):S_ISDIR(st.st_mode)?DIRS:0;
        group[fd]=g;
        add(g,OPEN,1);
        errno=saved;
    }
    return fd;
}
#define HOOK(fn) __attribute__((used,section("__DATA,__interpose"))) static const struct {void *replacement,*original;} hook_##fn={(void*)count_##fn,(void*)fn}
#define MODE va_list ap; va_start(ap,flags); int mode=(flags&O_CREAT)?va_arg(ap,int):0; va_end(ap)
static int count_open(const char *p,int flags,...) {MODE;return opened(open(p,flags,mode),p);}
static int count_openat(int dir,const char *p,int flags,...) {MODE;return opened(openat(dir,p,flags,mode),p);}
static int count_close(int f){if((unsigned)f<65536)group[f]=0;return close(f);}
static DIR *count_opendir(const char *p){DIR *d=opendir(p); if(d)add(DIRS,OPEN,1);return d;}
HOOK(open); HOOK(openat); HOOK(close); HOOK(opendir);
#define IO(fn,qual,what) static ssize_t count_##fn(int f,qual void *p,size_t n){ssize_t s=fn(f,p,n); if((unsigned)f<65536)add(group[f],what,s);return s;} HOOK(fn)
#define PIO(fn,qual,what) static ssize_t count_##fn(int f,qual void *p,size_t n,off_t o){ssize_t s=fn(f,p,n,o); if((unsigned)f<65536)add(group[f],what,s);return s;} HOOK(fn)
IO(read,,READ); IO(write,const,WRITE); PIO(pread,,READ); PIO(pwrite,const,WRITE);
#endif
#ifndef SAMPLER
#include <time.h>
#include <sys/file.h>
// Slots 1..4 count main/worker folder locks and elapsed nanoseconds.
static int count_flock(int f,int op) {
    if(!meter || op!=LOCK_EX || (unsigned)f>=65536 || group[f]!=DIRS)return flock(f,op);
    int i=pthread_main_np()?1:3;
    uint64_t before=clock_gettime_nsec_np(CLOCK_UPTIME_RAW);
    int rc=flock(f,op),saved=errno;
    meter[i+1]+=clock_gettime_nsec_np(CLOCK_UPTIME_RAW)-before;
    meter[i]++;
    errno=saved;
    return rc;
}
HOOK(flock);
#endif
