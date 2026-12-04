; Win64 MASM lazy-resolving tail-jump thunks forwarding System32\d3d11.dll exports.

EXTERN EnsureD3D11Initialized:PROC
PUBLIC g_thunkProcs

DEFINE_THUNK MACRO lbl, off
PUBLIC Thunk_&lbl
Thunk_&lbl PROC
    jmp qword ptr [g_thunkProcs + off]
Thunk_&lbl ENDP

LazyStub_&lbl PROC
    sub rsp, 88h
    mov qword ptr [rsp + 20h], rcx
    mov qword ptr [rsp + 28h], rdx
    mov qword ptr [rsp + 30h], r8
    mov qword ptr [rsp + 38h], r9
    movdqu xmmword ptr [rsp + 40h], xmm0
    movdqu xmmword ptr [rsp + 50h], xmm1
    movdqu xmmword ptr [rsp + 60h], xmm2
    movdqu xmmword ptr [rsp + 70h], xmm3
    call EnsureD3D11Initialized
    movdqu xmm3, xmmword ptr [rsp + 70h]
    movdqu xmm2, xmmword ptr [rsp + 60h]
    movdqu xmm1, xmmword ptr [rsp + 50h]
    movdqu xmm0, xmmword ptr [rsp + 40h]
    mov r9, qword ptr [rsp + 38h]
    mov r8, qword ptr [rsp + 30h]
    mov rdx, qword ptr [rsp + 28h]
    mov rcx, qword ptr [rsp + 20h]
    add rsp, 88h
    jmp qword ptr [g_thunkProcs + off]
LazyStub_&lbl ENDP
ENDM

.code
    DEFINE_THUNK 00, 0
    DEFINE_THUNK 01, 8
    DEFINE_THUNK 02, 16
    DEFINE_THUNK 03, 24
    DEFINE_THUNK 04, 32
    DEFINE_THUNK 05, 40
    DEFINE_THUNK 06, 48
    DEFINE_THUNK 07, 56
    DEFINE_THUNK 08, 64
    DEFINE_THUNK 09, 72
    DEFINE_THUNK 10, 80
    DEFINE_THUNK 11, 88
    DEFINE_THUNK 12, 96
    DEFINE_THUNK 13, 104
    DEFINE_THUNK 14, 112
    DEFINE_THUNK 15, 120
    DEFINE_THUNK 16, 128
    DEFINE_THUNK 17, 136
    DEFINE_THUNK 18, 144
    DEFINE_THUNK 19, 152
    DEFINE_THUNK 20, 160
    DEFINE_THUNK 21, 168
    DEFINE_THUNK 22, 176
    DEFINE_THUNK 23, 184
    DEFINE_THUNK 24, 192
    DEFINE_THUNK 25, 200
    DEFINE_THUNK 26, 208
    DEFINE_THUNK 27, 216
    DEFINE_THUNK 28, 224
    DEFINE_THUNK 29, 232
    DEFINE_THUNK 30, 240
    DEFINE_THUNK 31, 248
    DEFINE_THUNK 32, 256
    DEFINE_THUNK 33, 264
    DEFINE_THUNK 34, 272
    DEFINE_THUNK 35, 280
    DEFINE_THUNK 36, 288
    DEFINE_THUNK 37, 296
    DEFINE_THUNK 38, 304
    DEFINE_THUNK 39, 312
    DEFINE_THUNK 40, 320
    DEFINE_THUNK 41, 328
    DEFINE_THUNK 42, 336
    DEFINE_THUNK 43, 344
    DEFINE_THUNK 44, 352
    DEFINE_THUNK 45, 360
    DEFINE_THUNK 46, 368
    DEFINE_THUNK 47, 376
    DEFINE_THUNK 48, 384

.data
ALIGN 8
g_thunkProcs:
    QWORD LazyStub_00, LazyStub_01, LazyStub_02, LazyStub_03, LazyStub_04, LazyStub_05, LazyStub_06
    QWORD LazyStub_07, LazyStub_08, LazyStub_09, LazyStub_10, LazyStub_11, LazyStub_12, LazyStub_13
    QWORD LazyStub_14, LazyStub_15, LazyStub_16, LazyStub_17, LazyStub_18, LazyStub_19, LazyStub_20
    QWORD LazyStub_21, LazyStub_22, LazyStub_23, LazyStub_24, LazyStub_25, LazyStub_26, LazyStub_27
    QWORD LazyStub_28, LazyStub_29, LazyStub_30, LazyStub_31, LazyStub_32, LazyStub_33, LazyStub_34
    QWORD LazyStub_35, LazyStub_36, LazyStub_37, LazyStub_38, LazyStub_39, LazyStub_40, LazyStub_41
    QWORD LazyStub_42, LazyStub_43, LazyStub_44, LazyStub_45, LazyStub_46, LazyStub_47, LazyStub_48

END
