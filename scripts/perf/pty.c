// A raw ping/pong and byte source, with an independent lifetime cap.
#include <termios.h>
#include <unistd.h>
#include <string.h>
int main(void){
    alarm(25);
    struct termios t;
    if(tcgetattr(0,&t))return 1;
    cfmakeraw(&t);
    if(tcsetattr(0,TCSANOW,&t))return 2;
    char c,block[4096];
    memset(block,'X',sizeof block);
    write(1,"!",1);
    while(read(0,&c,1)==1){
        if(c=='Q') return 0;
        if(c!='B'){write(1,&c,1);continue;}
        for(int left=5000000;left;){
            ssize_t n=write(1,block,left>4096?4096:left);
            if(n<=0)return 3;
            left-=n;
        }
    }
}
