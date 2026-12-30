# 如何和 MVCSH 对接（手册原文）

> 来源：J:/兴唐/2026工作/创新攻坚/业务模板/如何和MVCSH对接.docx。以下为随插件内置的手册原文整理，仅做标题格式转换与去重；手册中的默认密码、IP、账号等仅作示例，生产环境请按实际环境配置并修改默认口令。
## 应用身份信息对接

### MVCSH类对接

和MVCSH类应用对接。详细设计图如下：
MVCSH类应用需要做如下改造：
前端：
在跳转时，需要把登录后的session信息携带上，访问业务模板应用，在请求后台服务的时候，放入Cookie中，格式为MVCSH_SESSIONID=XXXXX；
MVCSH后端服务：
需要提供一个接口，通常放在**.external.**下（MVCSH规则，该名字的包下内容不校验session），需要返回的数据格式如下：
{
"code": 0,
"success": true,
"data": {
"roleTypeId": 1,
"roleId": 1,
"userName": "张三",
"userId": 1,
"parentOrgName": "西安",
"roleTypeName": "管理员",
"parentOrgId": 1,
"roleName": "管理员",
"account": "zhangsan"
}
}
后端部署统一安全网关，通过网关路由的请求会调用MVCSH后将返回的身份信息放到请求中，前端请求地址需要指向网关，由网关向后发出路由。mvcsh.authAddress配置的就是步骤①中实现的接口地址。网关的配置如下：
mvcsh:
address:
spring:
cloud:
gateway:
discovery:
locator:
enabled: true
httpclient:
connect-timeout: 60000
response-timeout: 60000
routes:
- id: mvcsh
uri: http://${xabp.rbac}
predicates:
- Path=/xxx/**
filters:
- MvcshSessionCheckFilter
业务模板中的business-safe-operator-plugins中有个UserInfoContext类，业务直接调用UserInfoContext.getUserInfo()即可获取到对应的身份信息；

#### 测试案例

① 实现鉴权接口，返回值如下：
② 启动服务，访问接口127.0.0.1:8090/basic/user/info，返回值如下：
③ 启动网关服务，访问接口127.0.0.1:8080/basic/user/info，返回人员信息，可看到值如下：
